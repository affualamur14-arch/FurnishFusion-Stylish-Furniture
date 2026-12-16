import React from 'react';
import {X} from 'lucide-react';
import {StoreProvider, useStore} from './context/StoreContext';
import {Header} from './components/Header';
import {Footer} from './components/Footer';
import {CartDrawer} from './components/CartDrawer';
import {HomePage} from './pages/HomePage';
import {ShopPage} from './pages/ShopPage';
import {ProductDetailPage} from './pages/ProductDetailPage';
import {ReviewProductPage} from './pages/ReviewProductPage';
import {LoginPage, RegisterPage} from './pages/AuthPages';
import {CartPage} from './pages/CartPage';
import {CheckoutPage} from './pages/CheckoutPage';
import {OrdersPage} from './pages/OrdersPage';
import {ProfilePage} from './pages/ProfilePage';
import {AboutPage} from './pages/AboutPage';
import {ContactPage} from './pages/ContactPage';

function ToastRegion() {
  const {toasts, dismissToast} = useStore();
  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 max-w-sm w-full px-4 sm:px-0">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl shadow-lg border text-sm ${
            t.type === 'error'
              ? 'bg-[#FDF2F2] border-[#E8BABA] text-[#8B3A3A]'
              : t.type === 'success'
                ? 'bg-[#1C1B19] border-[#33302D] text-white'
                : 'bg-white border-[#E6DFD5] text-[#1C1B19]'
          }`}
        >
          <span>{t.text}</span>
          <button
            type="button"
            onClick={() => dismissToast(t.id)}
            aria-label="Dismiss notification"
            className="opacity-70 hover:opacity-100 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ))}
    </div>
  );
}

function AppShell() {
  const {route} = useStore();
  const pathname = route.split('?')[0];

  let page: React.ReactNode;
  if (pathname === '/' || pathname === '') {
    page = <HomePage />;
  } else if (pathname === '/shop') {
    page = <ShopPage />;
  } else if (pathname.startsWith('/product/')) {
    const productId = decodeURIComponent(pathname.replace('/product/', ''));
    page = <ProductDetailPage productId={productId} />;
  } else if (pathname === '/review') {
    page = <ReviewProductPage />;
  } else if (pathname === '/login') {
    page = <LoginPage />;
  } else if (pathname === '/register') {
    page = <RegisterPage />;
  } else if (pathname === '/cart') {
    page = <CartPage />;
  } else if (pathname === '/checkout') {
    page = <CheckoutPage />;
  } else if (pathname === '/orders') {
    page = <OrdersPage />;
  } else if (pathname === '/profile') {
    page = <ProfilePage />;
  } else if (pathname === '/about') {
    page = <AboutPage />;
  } else if (pathname === '/contact') {
    page = <ContactPage />;
  } else {
    page = <HomePage />;
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#FAF8F5] text-[#1C1B19]">
      <Header />
      <main className="flex-1">{page}</main>
      <Footer />
      <CartDrawer />
      <ToastRegion />
    </div>
  );
}

export default function App() {
  return (
    <StoreProvider>
      <AppShell />
    </StoreProvider>
  );
}
