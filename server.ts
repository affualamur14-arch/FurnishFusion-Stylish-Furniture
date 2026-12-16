import crypto from 'crypto';
import dotenv from 'dotenv';
import express, {NextFunction, Request, Response} from 'express';
import fs from 'fs';
import path from 'path';
import {
  calculateDeliveryEstimate,
  GST_RATE,
  isValidIndianPincode,
} from './src/server/delivery.js';
import {
  CartRecord,
  getDiscountedPriceInr,
  sanitizeUser,
  store,
  verifyPassword,
} from './src/server/store.js';
import {
  getEmailConfig,
  sendContactInquiryEmail,
  sendDeliveryMilestoneEmails,
  sendOrderEmails,
} from './src/server/email.js';
import {getSnsConfig, publishOrderSnsNotification} from './src/server/sns.js';
import {DeliveryAddress, DeliveryMethod, PaymentMethod} from './src/shared/types.js';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

const SESSION_COOKIE_NAME = 'ff_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface SessionPayload {
  uid: string;
  email: string;
  exp: number;
}

function signSessionToken(payload: SessionPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${signature}`;
}

function verifySessionToken(token: string): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, signature] = parts;
  if (!encoded || !signature) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf-8'),
    ) as SessionPayload;
    if (!parsed.uid || !parsed.exp || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const pair of header.split(';')) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = pair.slice(0, eqIndex).trim();
    const value = pair.slice(eqIndex + 1).trim();
    try {
      result[key] = decodeURIComponent(value);
    } catch {
      result[key] = value;
    }
  }
  return result;
}

function setSessionCookie(res: Response, token: string): void {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(
      token,
    )}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=None; Partitioned`,
  );
}

function clearSessionCookie(res: Response): void {
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`,
  );
}

function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookies = parseCookies(req);
  return cookies[SESSION_COOKIE_NAME] || null;
}

interface AuthenticatedRequest extends Request {
  authUserId?: string;
}

function verifyMutationCsrf(req: Request, res: Response, next: NextFunction): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    next();
    return;
  }
  const customHeader = req.headers['x-requested-with'];
  if (customHeader === 'FurnishFusion') {
    next();
    return;
  }
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) {
        next();
        return;
      }
    } catch {
      // Fall through to rejection
    }
  }
  res.status(403).json({error: 'Invalid request origin.'});
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractToken(req);
  if (!token) {
    res.status(401).json({error: 'Please sign in to continue.'});
    return;
  }
  const payload = verifySessionToken(token);
  if (!payload) {
    clearSessionCookie(res);
    res.status(401).json({error: 'Your session has expired. Please sign in again.'});
    return;
  }
  const user = store.findUserById(payload.uid);
  if (!user) {
    clearSessionCookie(res);
    res.status(401).json({error: 'Account not found.'});
    return;
  }
  req.authUserId = user.userId;
  next();
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function isNonEmptyString(val: unknown, maxLen = 300): val is string {
  return typeof val === 'string' && val.trim().length > 0 && val.trim().length <= maxLen;
}

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({limit: '1mb'}));

  app.use('/api', verifyMutationCsrf);

  // Health endpoint for ALB / CloudWatch / Platform checks
  app.get('/api/health', (_req: Request, res: Response) => {
    const emailCfg = getEmailConfig();
    const snsCfg = getSnsConfig();
    res.json({
      status: 'ok',
      service: 'FurnishFusion',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      emailConfigured: emailCfg.configured,
      snsConfigured: snsCfg.configured,
      timestamp: new Date().toISOString(),
    });
  });

  // Dynamic IST Delivery Estimate API
  app.get('/api/delivery/estimate', (req: Request, res: Response) => {
    const pincode = typeof req.query.pincode === 'string' ? req.query.pincode : '516001';
    const method: DeliveryMethod = req.query.method === 'express' ? 'express' : 'standard';
    const subtotal = Number(req.query.subtotal ?? 0);
    const estimate = calculateDeliveryEstimate({
      pincode,
      method,
      subtotalInr: Number.isFinite(subtotal) ? subtotal : 0,
    });
    res.json({estimate});
  });

  // Authoritative Buy Now Review Summary API
  app.post('/api/review-summary', (req: Request, res: Response) => {
    const {productId, selectedColor, quantity, deliveryMethod, pincode} = req.body as {
      productId?: unknown;
      selectedColor?: unknown;
      quantity?: unknown;
      deliveryMethod?: unknown;
      pincode?: unknown;
    };

    if (typeof productId !== 'string') {
      res.status(400).json({error: 'Product ID is required.'});
      return;
    }
    const product = store.getProductById(productId);
    if (!product) {
      res.status(404).json({error: 'Product not found.'});
      return;
    }

    const chosenColor =
      typeof selectedColor === 'string' && selectedColor.trim()
        ? selectedColor.trim()
        : store.getDefaultAvailableColor(product);
    const colorObj = product.colors.find(
      (c) => c.name.toLowerCase() === chosenColor.toLowerCase(),
    );
    const colorAvailable = Boolean(colorObj && colorObj.available);

    const qty = Math.max(1, Math.min(Math.floor(Number(quantity) || 1), Math.max(1, product.stock)));
    const originalUnitPriceInr = product.priceInr;
    const unitPriceInr = getDiscountedPriceInr(product.priceInr, product.discountPercent);
    const originalSubtotalInr = originalUnitPriceInr * qty;
    const subtotalInr = unitPriceInr * qty;
    const discountInr = Math.max(0, originalSubtotalInr - subtotalInr);
    const taxesInr = Math.round(subtotalInr * GST_RATE);

    const method: DeliveryMethod = deliveryMethod === 'express' ? 'express' : 'standard';
    const pin = typeof pincode === 'string' && pincode.trim() ? pincode.trim() : '516001';
    const estimate = calculateDeliveryEstimate({
      pincode: pin,
      method,
      subtotalInr,
    });

    const deliveryChargesInr = estimate.serviceable ? estimate.deliveryChargeInr : 0;
    const finalAmountInr = subtotalInr + taxesInr + deliveryChargesInr;

    res.json({
      review: {
        product,
        selectedColor: colorObj ? colorObj.name : chosenColor,
        colorAvailable,
        quantity: qty,
        originalUnitPriceInr,
        unitPriceInr,
        originalSubtotalInr,
        discountInr,
        subtotalInr,
        taxesInr,
        deliveryChargesInr,
        finalAmountInr,
        estimate,
      },
    });
  });

  // Catalog & Search / Filter API
  app.get('/api/products', (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const showcase = typeof req.query.showcase === 'string' ? req.query.showcase.trim() : '';
    const minPrice = Number(req.query.minPrice);
    const maxPrice = Number(req.query.maxPrice);
    const minRating = Number(req.query.minRating);
    const inStockOnly = req.query.inStock === 'true';
    const discountedOnly = req.query.discounted === 'true';
    const sort = typeof req.query.sort === 'string' ? req.query.sort : 'featured';

    let items = [...store.getProducts()];

    if (q) {
      items = items.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q) ||
          p.showcaseGroup.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          p.material.toLowerCase().includes(q) ||
          p.colors.some((c) => c.name.toLowerCase().includes(q)),
      );
    }

    if (category && category !== 'All') {
      items = items.filter((p) => p.category === category);
    }

    if (showcase && showcase !== 'All') {
      items = items.filter((p) => p.showcaseGroup === showcase);
    }

    if (Number.isFinite(minPrice) && minPrice > 0) {
      items = items.filter(
        (p) => getDiscountedPriceInr(p.priceInr, p.discountPercent) >= minPrice,
      );
    }

    if (Number.isFinite(maxPrice) && maxPrice > 0) {
      items = items.filter(
        (p) => getDiscountedPriceInr(p.priceInr, p.discountPercent) <= maxPrice,
      );
    }

    if (Number.isFinite(minRating) && minRating > 0) {
      items = items.filter((p) => p.rating >= minRating);
    }

    if (inStockOnly) {
      items = items.filter((p) => p.stock > 0);
    }

    if (discountedOnly) {
      items = items.filter((p) => p.discountPercent > 0);
    }

    const effectivePrice = (p: (typeof items)[number]) =>
      getDiscountedPriceInr(p.priceInr, p.discountPercent);

    switch (sort) {
      case 'price-asc':
        items.sort((a, b) => effectivePrice(a) - effectivePrice(b));
        break;
      case 'price-desc':
        items.sort((a, b) => effectivePrice(b) - effectivePrice(a));
        break;
      case 'newest':
        items.sort((a, b) => Number(b.isNewArrival) - Number(a.isNewArrival));
        break;
      case 'popular':
        items.sort((a, b) => b.reviewCount - a.reviewCount);
        break;
      default:
        items.sort((a, b) => Number(b.featured) - Number(a.featured) || b.rating - a.rating);
        break;
    }

    res.json({products: items, total: items.length});
  });

  app.get('/api/products/:productId', (req: Request, res: Response) => {
    const product = store.getProductById(req.params.productId);
    if (!product) {
      res.status(404).json({error: 'Product not found.'});
      return;
    }
    const related = store
      .getProducts()
      .filter(
        (p) =>
          p.productId !== product.productId &&
          (p.category === product.category || p.showcaseGroup === product.showcaseGroup),
      )
      .slice(0, 4);

    res.json({product, related});
  });

  app.post('/api/products/:productId/reviews', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = store.findUserById(req.authUserId!);
    if (!user) {
      res.status(401).json({error: 'Account not found.'});
      return;
    }
    const {rating, comment} = req.body as {rating?: unknown; comment?: unknown};
    const parsedRating = Number(rating);
    if (!Number.isInteger(parsedRating) || parsedRating < 1 || parsedRating > 5) {
      res.status(400).json({error: 'Rating must be between 1 and 5.'});
      return;
    }
    if (!isNonEmptyString(comment, 800)) {
      res.status(400).json({error: 'Please enter a review comment.'});
      return;
    }

    const updated = store.addProductReview(
      req.params.productId,
      user.fullName,
      parsedRating,
      comment.trim(),
    );
    if (!updated) {
      res.status(404).json({error: 'Product not found.'});
      return;
    }
    res.status(201).json({product: updated});
  });

  // Authentication Routes
  app.post('/api/auth/register', (req: Request, res: Response) => {
    const {fullName, email, phone, password, confirmPassword} = req.body as Record<string, unknown>;

    if (!isNonEmptyString(fullName, 120)) {
      res.status(400).json({error: 'Full name is required.'});
      return;
    }
    if (typeof email !== 'string' || !isValidEmail(email)) {
      res.status(400).json({error: 'Please provide a valid email address.'});
      return;
    }
    if (!isNonEmptyString(phone, 30) || phone.trim().length < 7) {
      res.status(400).json({error: 'Please provide a valid phone number.'});
      return;
    }
    if (typeof password !== 'string' || password.length < 8) {
      res.status(400).json({error: 'Password must be at least 8 characters long.'});
      return;
    }
    if (password !== confirmPassword) {
      res.status(400).json({error: 'Passwords do not match.'});
      return;
    }
    if (store.findUserByEmail(email)) {
      res.status(409).json({error: 'An account with this email address already exists.'});
      return;
    }

    const user = store.createUser({
      fullName,
      email,
      phone,
      password,
    });

    const token = signSessionToken({
      uid: user.userId,
      email: user.email,
      exp: Date.now() + SESSION_TTL_MS,
    });
    setSessionCookie(res, token);

    res.status(201).json({
      user: sanitizeUser(user),
      token,
      message: 'Account created successfully. Welcome to FurnishFusion.',
    });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const {email, password} = req.body as Record<string, unknown>;
    if (typeof email !== 'string' || !isValidEmail(email) || typeof password !== 'string') {
      res.status(400).json({error: 'Please enter a valid email and password.'});
      return;
    }

    const user = store.findUserByEmail(email);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      res.status(401).json({error: 'Invalid email or password.'});
      return;
    }

    const token = signSessionToken({
      uid: user.userId,
      email: user.email,
      exp: Date.now() + SESSION_TTL_MS,
    });
    setSessionCookie(res, token);

    res.json({
      user: sanitizeUser(user),
      token,
      message: 'Signed in successfully.',
    });
  });

  app.post('/api/auth/reset-password', (req: Request, res: Response) => {
    const {email, phone, newPassword} = req.body as Record<string, unknown>;
    if (typeof email !== 'string' || !isValidEmail(email)) {
      res.status(400).json({error: 'Please provide a valid email address.'});
      return;
    }
    if (!isNonEmptyString(phone, 30)) {
      res.status(400).json({error: 'Please enter the phone number associated with your account.'});
      return;
    }
    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      res.status(400).json({error: 'New password must be at least 8 characters long.'});
      return;
    }

    const user = store.findUserByEmail(email);
    const cleanInputPhone = phone.replace(/\D/g, '');
    const cleanStoredPhone = user ? user.phone.replace(/\D/g, '') : '';
    if (!user || cleanInputPhone !== cleanStoredPhone) {
      res.status(400).json({error: 'Email and phone number do not match an existing account.'});
      return;
    }

    store.updateUserPassword(email, newPassword);
    res.json({message: 'Your password has been updated. You may now sign in.'});
  });

  app.post('/api/auth/logout', (_req: Request, res: Response) => {
    clearSessionCookie(res);
    res.json({message: 'Signed out successfully.'});
  });

  app.get('/api/auth/me', (req: Request, res: Response) => {
    const token = extractToken(req);
    if (!token) {
      res.json({user: null});
      return;
    }
    const payload = verifySessionToken(token);
    if (!payload) {
      clearSessionCookie(res);
      res.json({user: null});
      return;
    }
    const user = store.findUserById(payload.uid);
    if (!user) {
      clearSessionCookie(res);
      res.json({user: null});
      return;
    }
    res.json({user: sanitizeUser(user), token});
  });

  // Profile Routes
  app.put('/api/profile', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const {fullName, phone, address, city, state, postalCode} = req.body as Record<string, unknown>;
    if (!isNonEmptyString(fullName, 120)) {
      res.status(400).json({error: 'Full name is required.'});
      return;
    }
    if (!isNonEmptyString(phone, 30) || phone.trim().length < 7) {
      res.status(400).json({error: 'Valid phone number is required.'});
      return;
    }

    const updated = store.updateUserProfile(req.authUserId!, {
      fullName,
      phone,
      address: typeof address === 'string' ? address.slice(0, 300) : '',
      city: typeof city === 'string' ? city.slice(0, 100) : '',
      state: typeof state === 'string' ? state.slice(0, 100) : '',
      postalCode: typeof postalCode === 'string' ? postalCode.slice(0, 10) : '',
    });

    if (!updated) {
      res.status(404).json({error: 'Account not found.'});
      return;
    }
    res.json({user: sanitizeUser(updated), message: 'Profile details saved.'});
  });

  // Shopping Cart Routes
  app.get('/api/cart', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const records = store.getUserCartRecords(req.authUserId!);
    const method: DeliveryMethod = req.query.method === 'express' ? 'express' : 'standard';
    const pincode = typeof req.query.pincode === 'string' ? req.query.pincode : '516001';
    res.json({cart: store.buildCartSummary(records, method, pincode)});
  });

  app.post('/api/cart/preview', (req: Request, res: Response) => {
    const items = Array.isArray(req.body?.items) ? (req.body.items as CartRecord[]) : [];
    const method: DeliveryMethod = req.body?.deliveryMethod === 'express' ? 'express' : 'standard';
    const pincode = typeof req.body?.pincode === 'string' ? req.body.pincode : '516001';
    res.json({cart: store.buildCartSummary(items, method, pincode)});
  });

  app.post('/api/cart/items', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const {productId, quantity, selectedColor} = req.body as {
      productId?: unknown;
      quantity?: unknown;
      selectedColor?: unknown;
    };
    if (typeof productId !== 'string') {
      res.status(400).json({error: 'Product ID is required.'});
      return;
    }
    const qty = Number(quantity ?? 1);
    if (!Number.isFinite(qty) || qty < 1) {
      res.status(400).json({error: 'Quantity must be at least 1.'});
      return;
    }
    const result = store.addToUserCart(
      req.authUserId!,
      productId,
      qty,
      typeof selectedColor === 'string' ? selectedColor : undefined,
    );
    if (!result.ok) {
      res.status(400).json({error: result.error});
      return;
    }
    res.json({cart: result.cart});
  });

  app.put('/api/cart', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const items = Array.isArray(req.body?.items) ? (req.body.items as CartRecord[]) : [];
    const cart = store.setUserCart(req.authUserId!, items);
    res.json({cart});
  });

  app.post('/api/cart/merge', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const guestItems = Array.isArray(req.body?.items) ? (req.body.items as CartRecord[]) : [];
    const cart = store.mergeGuestCart(req.authUserId!, guestItems);
    res.json({cart});
  });

  // Checkout & Order Routes
  app.post('/api/checkout', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body as {
      deliveryAddress?: Partial<DeliveryAddress>;
      deliveryMethod?: unknown;
      buyNowItem?: {
        productId?: string;
        quantity?: number;
        selectedColor?: string;
      };
      paymentMethod?: unknown;
      paymentDetails?: {
        cardNumber?: string;
        expiry?: string;
        cvv?: string;
        upiId?: string;
      };
    };

    const addr = body.deliveryAddress;
    if (
      !addr ||
      !isNonEmptyString(addr.fullName, 120) ||
      typeof addr.email !== 'string' ||
      !isValidEmail(addr.email) ||
      !isNonEmptyString(addr.phone, 30) ||
      !isNonEmptyString(addr.address, 300) ||
      !isNonEmptyString(addr.city, 100) ||
      !isNonEmptyString(addr.state, 100) ||
      !isNonEmptyString(addr.postalCode, 10)
    ) {
      res.status(400).json({error: 'Please complete all required delivery address fields.'});
      return;
    }

    if (!isValidIndianPincode(addr.postalCode)) {
      res.status(400).json({error: 'Please enter a valid 6-digit Indian PIN code (e.g. 400001).'});
      return;
    }

    const deliveryMethod: DeliveryMethod =
      body.deliveryMethod === 'express' ? 'express' : 'standard';

    const method = body.paymentMethod;
    if (method !== 'card' && method !== 'upi' && method !== 'cod') {
      res.status(400).json({error: 'Please choose a valid payment method.'});
      return;
    }

    let paymentReference = `COD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    if (method === 'card') {
      const digits = (body.paymentDetails?.cardNumber || '').replace(/\s+/g, '');
      const expiry = (body.paymentDetails?.expiry || '').trim();
      const cvv = (body.paymentDetails?.cvv || '').trim();
      if (!/^\d{13,19}$/.test(digits)) {
        res.status(400).json({error: 'Please enter a valid 13–19 digit card number.'});
        return;
      }
      if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(expiry)) {
        res.status(400).json({error: 'Please enter a valid card expiry date (MM/YY).'});
        return;
      }
      if (!/^\d{3,4}$/.test(cvv)) {
        res.status(400).json({error: 'Please enter a valid 3 or 4 digit security code.'});
        return;
      }
      paymentReference = `CARD-****${digits.slice(-4)}-${crypto
        .randomBytes(3)
        .toString('hex')
        .toUpperCase()}`;
    } else if (method === 'upi') {
      const upi = (body.paymentDetails?.upiId || '').trim();
      if (!/^[\w.-]{2,}@[a-zA-Z]{2,}$/.test(upi)) {
        res.status(400).json({error: 'Please enter a valid UPI ID (e.g. name@okaxis).'});
        return;
      }
      paymentReference = `UPI-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    }

    let itemsOverride: CartRecord[] | undefined;
    if (body.buyNowItem && typeof body.buyNowItem.productId === 'string') {
      itemsOverride = [
        {
          productId: body.buyNowItem.productId,
          quantity: Number(body.buyNowItem.quantity || 1),
          selectedColor: body.buyNowItem.selectedColor || 'Standard',
        },
      ];
    }

    const result = store.createOrder({
      userId: req.authUserId!,
      deliveryAddress: {
        fullName: addr.fullName.trim(),
        email: addr.email.trim().toLowerCase(),
        phone: addr.phone.trim(),
        address: addr.address.trim(),
        city: addr.city.trim(),
        state: addr.state.trim(),
        postalCode: addr.postalCode.trim(),
      },
      deliveryMethod,
      paymentMethod: method as PaymentMethod,
      paymentReference,
      itemsOverride,
    });

    if (!result.ok || !result.order) {
      res.status(result.status || 400).json({error: result.error});
      return;
    }

    const [emailDispatch, snsDispatch] = await Promise.all([
      sendOrderEmails(result.order),
      publishOrderSnsNotification({order: result.order, eventType: 'ORDER_PLACED'}),
    ]);

    store.recordSnsNotification(result.order.orderId, snsDispatch.event);
    const channelParts: string[] = [];
    if (snsDispatch.liveDelivered) {
      channelParts.push('Amazon SNS');
    } else {
      channelParts.push('Amazon SNS (Preview)');
    }
    if (emailDispatch.customerSent || emailDispatch.ownerSent) {
      channelParts.push(emailDispatch.channel);
    }

    const updatedOrder =
      store.updateOrderNotification(
        result.order.orderId,
        snsDispatch.liveDelivered || emailDispatch.customerSent || emailDispatch.ownerSent,
        channelParts.join(' + '),
        emailDispatch,
      ) || result.order;

    res.status(201).json({
      order: updatedOrder,
      emailDispatch,
      snsEvent: snsDispatch.event,
      message: `Order ${updatedOrder.orderId} confirmed.`,
    });
  });

  app.get('/api/orders', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const orders = store.getOrdersByUser(req.authUserId!);
    res.json({orders});
  });

  app.get('/api/orders/:orderId', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const order = store.getOrderForUser(req.authUserId!, req.params.orderId);
    if (!order) {
      res.status(404).json({error: 'Order not found.'});
      return;
    }
    res.json({order});
  });

  app.post(
    '/api/orders/:orderId/advance-delivery',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const requestedStage = req.body?.stage as
        | 'Processing'
        | 'Shipped'
        | 'Out for Delivery'
        | undefined;
      if (
        requestedStage !== undefined &&
        requestedStage !== 'Processing' &&
        requestedStage !== 'Shipped' &&
        requestedStage !== 'Out for Delivery'
      ) {
        res.status(400).json({error: 'Invalid delivery stage requested.'});
        return;
      }

      const result = store.advanceOrderDeliveryStage(
        req.authUserId!,
        req.params.orderId,
        requestedStage,
      );
      if (!result.ok || !result.order || !result.stage) {
        res.status(400).json({error: result.error});
        return;
      }

      const snsEventType =
        result.stage === 'Processing'
          ? 'PROCESSING'
          : result.stage === 'Shipped'
            ? 'SHIPPED'
            : 'OUT_FOR_DELIVERY_OTP';

      const [snsResult, emailSent] = await Promise.all([
        publishOrderSnsNotification({
          order: result.order,
          eventType: snsEventType,
          otp: result.generatedOtp,
        }),
        result.stage === 'Shipped' || result.stage === 'Out for Delivery'
          ? sendDeliveryMilestoneEmails({
              order: result.order,
              stage: result.stage === 'Shipped' ? 'SHIPPED' : 'OUT_FOR_DELIVERY_OTP',
              otp: result.generatedOtp,
            })
          : Promise.resolve(false),
      ]);

      const updatedOrder =
        store.recordSnsNotification(result.order.orderId, snsResult.event) || result.order;

      const otpDeliveredViaExternalTransport = snsResult.liveDelivered || emailSent;
      res.json({
        order: updatedOrder,
        snsEvent: snsResult.event,
        previewOtp:
          result.stage === 'Out for Delivery' && !otpDeliveredViaExternalTransport
            ? result.generatedOtp
            : undefined,
        message:
          result.stage === 'Out for Delivery'
            ? snsResult.liveDelivered
              ? `Order is Out for Delivery. Delivery OTP sent via Amazon SNS to ${snsResult.event.recipientPhone}.`
              : emailSent
                ? `Order is Out for Delivery. Delivery OTP sent via email to ${result.order.deliveryAddress.email}.`
                : 'Order is Out for Delivery. Delivery OTP generated (preview mode).'
            : `Order updated to ${result.stage} with Amazon SNS notification.`,
      });
    },
  );

  app.post(
    '/api/orders/:orderId/resend-otp',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const result = store.resendDeliveryOtp(req.authUserId!, req.params.orderId);
      if (!result.ok || !result.order || !result.generatedOtp) {
        res.status(400).json({error: result.error});
        return;
      }

      const [snsResult, emailSent] = await Promise.all([
        publishOrderSnsNotification({
          order: result.order,
          eventType: 'OUT_FOR_DELIVERY_OTP',
          otp: result.generatedOtp,
        }),
        sendDeliveryMilestoneEmails({
          order: result.order,
          stage: 'OUT_FOR_DELIVERY_OTP',
          otp: result.generatedOtp,
        }),
      ]);

      const updatedOrder =
        store.recordSnsNotification(result.order.orderId, snsResult.event) || result.order;

      const otpDeliveredViaExternalTransport = snsResult.liveDelivered || emailSent;
      res.json({
        order: updatedOrder,
        snsEvent: snsResult.event,
        previewOtp: !otpDeliveredViaExternalTransport ? result.generatedOtp : undefined,
        message: snsResult.liveDelivered
          ? `Fresh Delivery OTP dispatched via Amazon SNS to ${snsResult.event.recipientPhone}.`
          : 'Fresh Delivery OTP generated.',
      });
    },
  );

  app.post(
    '/api/orders/:orderId/verify-delivery-otp',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const otp = typeof req.body?.otp === 'string' ? req.body.otp : '';
      const result = store.verifyDeliveryOtp(req.authUserId!, req.params.orderId, otp);
      if (!result.ok || !result.order) {
        res.status(result.status || 400).json({error: result.error});
        return;
      }

      const [snsResult] = await Promise.all([
        publishOrderSnsNotification({
          order: result.order,
          eventType: 'DELIVERED',
        }),
        sendDeliveryMilestoneEmails({
          order: result.order,
          stage: 'DELIVERED',
        }),
      ]);

      const updatedOrder =
        store.recordSnsNotification(result.order.orderId, snsResult.event) || result.order;

      res.json({
        order: updatedOrder,
        snsEvent: snsResult.event,
        message: snsResult.liveDelivered
          ? 'Delivery verified via OTP! Delivered notification sent via Amazon SNS.'
          : 'Delivery verified via OTP! Order marked Delivered and SNS delivery notification recorded.',
      });
    },
  );

  app.post('/api/orders/:orderId/cancel', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const result = store.cancelOrder(req.authUserId!, req.params.orderId);
    if (!result.ok) {
      res.status(400).json({error: result.error});
      return;
    }
    res.json({order: result.order, message: 'Order cancelled and inventory restored.'});
  });

  // Contact & Newsletter Routes
  app.post('/api/contact', async (req: Request, res: Response) => {
    const {name, email, subject, message} = req.body as Record<string, unknown>;
    if (!isNonEmptyString(name, 120)) {
      res.status(400).json({error: 'Please enter your name.'});
      return;
    }
    if (typeof email !== 'string' || !isValidEmail(email)) {
      res.status(400).json({error: 'Please enter a valid email address.'});
      return;
    }
    if (!isNonEmptyString(subject, 200)) {
      res.status(400).json({error: 'Please enter a subject.'});
      return;
    }
    if (!isNonEmptyString(message, 2000)) {
      res.status(400).json({error: 'Please enter your message.'});
      return;
    }

    const saved = store.saveContact({
      name: name.trim(),
      email: email.trim().toLowerCase(),
      subject: subject.trim(),
      message: message.trim(),
    });
    const emailed = await sendContactInquiryEmail(saved);
    res.status(201).json({
      submissionId: saved.id,
      emailed,
      message: emailed
        ? 'Thank you for contacting FurnishFusion. Your inquiry has been sent to tippuabdulrehman84@gmail.com.'
        : 'Thank you for contacting FurnishFusion. Our concierge team will respond within 1 business day.',
    });
  });

  app.post('/api/newsletter', (req: Request, res: Response) => {
    const {email} = req.body as Record<string, unknown>;
    if (typeof email !== 'string' || !isValidEmail(email)) {
      res.status(400).json({error: 'Please enter a valid email address.'});
      return;
    }
    const {alreadySubscribed} = store.subscribeNewsletter(email);
    res.status(201).json({
      message: alreadySubscribed
        ? 'You are already subscribed to FurnishFusion seasonal previews.'
        : 'Welcome! You are now subscribed to FurnishFusion seasonal previews.',
    });
  });

  // Vite dev middleware or static dist serving
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({error: 'API route not found.'});
        return;
      }
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FurnishFusion server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
