import {useMemo, useState} from 'react';
import database from './furnishfusion-db.json';
import heroImage from './media_d6bb0600eabca5779ceb3bdcbfdf74e2.jpg';
import productImage from './media_ebbab0a186c25e685c02bece4f61899f.jpg';

type Product = {
  productId: string;
  name: string;
  category: string;
  description: string;
  priceInr: number;
  discountPercent: number;
  rating: number;
  featured?: boolean;
};

const products = database.products as Product[];
const formatPrice = (price: number) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(price);

export default function App() {
  const [category, setCategory] = useState('All');
  const [cartCount, setCartCount] = useState(0);

  const categories = useMemo(
    () => ['All', ...Array.from(new Set(products.map((product) => product.category)))],
    [],
  );

  const visibleProducts =
    category === 'All'
      ? products
      : products.filter((product) => product.category === category);

  return (
    <div className="min-h-screen bg-[#FAF8F5] text-[#1C1B19]">
      <header className="border-b border-[#E6DFD5] bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-4">
          <button
            type="button"
            className="font-display text-2xl font-semibold"
            onClick={() => setCategory('All')}
          >
            FurnishFusion
          </button>
          <nav className="hidden items-center gap-7 text-sm md:flex" aria-label="Main navigation">
            <button type="button" onClick={() => setCategory('All')}>Collection</button>
            <button type="button" onClick={() => setCategory('Sofas and Couches')}>Living</button>
            <button type="button" onClick={() => setCategory('Dining Tables')}>Dining</button>
          </nav>
          <button
            type="button"
            className="rounded-full border border-[#D8CDBD] px-4 py-2 text-sm"
            aria-label={`${cartCount} items in cart`}
          >
            Cart ({cartCount})
          </button>
        </div>
      </header>

      <main>
        <section className="mx-auto grid max-w-6xl gap-8 px-5 py-16 md:grid-cols-[1.1fr_0.9fr] md:items-center">
          <div>
            <p className="mb-4 text-sm uppercase tracking-[0.24em] text-[#8B5E3C]">Handcrafted interiors</p>
            <h1 className="font-display max-w-xl text-5xl leading-[1.05] md:text-7xl">
              Furniture made for considered living.
            </h1>
            <p className="mt-6 max-w-lg text-lg leading-8 text-[#686159]">
              Discover enduring pieces in natural materials, designed for comfort and made to last.
            </p>
          </div>
          <img
            src={heroImage}
            alt="Modern furnished living space"
            className="h-[360px] w-full rounded-[2rem] object-cover shadow-xl"
          />
        </section>

        <section className="mx-auto max-w-6xl px-5 pb-20">
          <div className="mb-8 flex flex-wrap gap-2" aria-label="Filter products">
            {categories.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => setCategory(item)}
                className={`rounded-full border px-4 py-2 text-sm transition ${
                  category === item
                    ? 'border-[#1C1B19] bg-[#1C1B19] text-white'
                    : 'border-[#D8CDBD] bg-white hover:border-[#8B5E3C]'
                }`}
              >
                {item}
              </button>
            ))}
          </div>

          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {visibleProducts.map((product) => {
              const discountedPrice =
                product.priceInr * (1 - product.discountPercent / 100);
              return (
                <article
                  key={product.productId}
                  className="overflow-hidden rounded-2xl border border-[#E6DFD5] bg-white"
                >
                  <img
                    src={productImage}
                    alt={product.name}
                    className="h-64 w-full object-cover"
                  />
                  <div className="p-5">
                    <p className="text-xs uppercase tracking-[0.16em] text-[#8B5E3C]">
                      {product.category}
                    </p>
                    <h2 className="mt-2 font-display text-xl">{product.name}</h2>
                    <p className="mt-2 line-clamp-2 text-sm leading-6 text-[#686159]">
                      {product.description}
                    </p>
                    <div className="mt-5 flex items-center justify-between gap-3">
                      <div>
                        <span className="font-semibold">{formatPrice(discountedPrice)}</span>
                        {product.discountPercent > 0 && (
                          <span className="ml-2 text-sm text-[#686159] line-through">
                            {formatPrice(product.priceInr)}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setCartCount((count) => count + 1)}
                        className="rounded-full bg-[#1C1B19] px-4 py-2 text-sm text-white"
                      >
                        Add
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      </main>

      <footer className="border-t border-[#E6DFD5] px-5 py-8 text-center text-sm text-[#686159]">
        FurnishFusion — crafted for comfortable homes.
      </footer>
    </div>
  );
}
