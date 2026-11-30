"use client";

import { useState } from "react";
import { useCart } from "./CartContext";
import type { Product } from "@/lib/products";
import { FLASH_SALE, flashSaleUnitPrice, isFlashSaleActive, isFlashSaleEligible } from "@/lib/flashSale";

export default function ProductCard({ product }: { product: Product }) {
  const { addItem } = useCart();
  const [added, setAdded] = useState(false);
  const hasColors = !!product.colors && product.colors.length > 0;
  const [color, setColor] = useState(hasColors ? "" : undefined);

  const onSale =
    product.product_type === "retail" && isFlashSaleActive() && isFlashSaleEligible(product.price);
  const salePrice = flashSaleUnitPrice(product.price, product.product_type);

  function handleAdd() {
    if (hasColors && !color) return;
    addItem({
      productId: product.id,
      name: product.name,
      price: salePrice,
      originalPrice: onSale ? product.price : undefined,
      quantity: 1,
      imageUrl: product.image_url ?? undefined,
      orderType: product.product_type,
      color: color || undefined,
    });
    setAdded(true);
    setTimeout(() => setAdded(false), 1500);
  }

  return (
    <div className="group relative rounded-xl border border-black/10 p-3 transition hover:shadow-md">
      {/* Festive corner decoration - shown during the holiday sale window
          regardless of whether this particular piece is on sale, since it's
          seasonal dressing rather than a discount flag. Sits on the outer
          card (not inside the image wrapper below), which clips anything
          positioned past its edge via overflow-hidden - that's what made an
          earlier version of this barely visible. There's no standalone
          "Santa hat" emoji in Unicode, so this is a small hand-drawn one. */}
      {isFlashSaleActive() && (
        <svg
          aria-hidden
          viewBox="0 0 100 100"
          className="absolute -left-3 -top-3 z-20 h-16 w-16 -rotate-[20deg] drop-shadow-lg"
        >
          <path
            d="M15 85 Q5 60 25 35 Q45 10 85 15 Q90 25 70 30 Q40 35 30 60 Q28 75 35 85 Z"
            fill="#e21e1e"
            stroke="#fff"
            strokeWidth="2"
          />
          <circle cx="82" cy="18" r="11" fill="#fff" />
          <rect x="8" y="76" width="38" height="16" rx="8" fill="#fff" />
        </svg>
      )}
      <div className="aspect-square w-full overflow-hidden rounded-lg bg-neutral-100">
        {product.image_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={product.image_url}
            alt={product.name}
            className="h-full w-full object-cover transition group-hover:scale-105"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-xs text-neutral-400">
            Photo coming soon
          </div>
        )}
      </div>
      <p className="mt-3 font-medium">{product.name}</p>
      {onSale ? (
        <>
          <span className="inline-block rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
            {FLASH_SALE.percent}% off
          </span>
          <p className="mt-1 text-sm">
            <span className="mr-1.5 text-neutral-400 line-through">
              ₦{product.price.toLocaleString()}
            </span>
            <span className="font-semibold text-red-600">₦{salePrice.toLocaleString()}</span>
          </p>
        </>
      ) : (
        <p className="text-sm text-neutral-500">₦{product.price.toLocaleString()}</p>
      )}
      {hasColors && (
        <select
          value={color}
          onChange={(e) => setColor(e.target.value)}
          className="mt-2 w-full rounded-md border border-black/15 px-2 py-1.5 text-sm"
        >
          <option value="">Choose a color…</option>
          {product.colors!.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      )}
      <button
        onClick={handleAdd}
        disabled={product.stock <= 0 || (hasColors && !color)}
        className="mt-2 w-full rounded-full bg-brand-black py-2 text-sm text-brand-gold-light disabled:cursor-not-allowed disabled:bg-neutral-300 disabled:text-neutral-500"
      >
        {product.stock <= 0 ? "Out of stock" : added ? "Added ✓" : "Add to cart"}
      </button>
    </div>
  );
}
