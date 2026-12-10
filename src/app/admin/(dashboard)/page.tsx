"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

type Stats = {
  totalOrders: number;
  paidOrders: number;
  totalSignups: number;
  totalInquiries: number;
  totalProducts: number;
  inventoryValue: number;
  amountSold: number;
  piecesSold: number;
  availableProducts: number;
  soldOutProducts: number;
  referralCreditOwed: number;
  referrersOwed: number;
};

// Orders in these statuses count as sold - paid but not yet marked fulfilled
// still represents money actually taken, so both count toward revenue.
const SOLD_STATUSES = new Set(["paid", "fulfilled"]);

export default function AdminOverviewPage() {
  const [stats, setStats] = useState<Stats | null>(null);

  useEffect(() => {
    async function load() {
      const [ordersRes, signupsRes, inquiriesRes, productsRes, referralRes] = await Promise.all([
        fetch("/api/admin/orders").then((r) => r.json()),
        fetch("/api/admin/signups").then((r) => r.json()),
        fetch("/api/admin/wholesale-inquiries").then((r) => r.json()),
        fetch("/api/admin/products").then((r) => r.json()),
        fetch("/api/admin/referral-credits-summary").then((r) => r.json()),
      ]);

      // Retail-only - pre-order has its own Overview at /admin/preorder,
      // so mixing the two channels here would double-count stock value,
      // orders, and pieces sold across two different sales models.
      const orders: {
        status: string;
        total: number;
        order_type: string;
        order_items: { quantity: number }[];
      }[] = (ordersRes.orders ?? []).filter((o: { order_type: string }) => o.order_type === "retail");
      const products: { price: number; stock: number; active: boolean; product_type: string }[] = (
        productsRes.products ?? []
      ).filter((p: { product_type: string }) => p.product_type === "retail");

      setStats({
        totalOrders: orders.length,
        paidOrders: orders.filter((o) => o.status === "paid").length,
        totalSignups: (signupsRes.signups ?? []).length,
        totalInquiries: (inquiriesRes.inquiries ?? []).length,
        totalProducts: products.length,
        availableProducts: products.filter((p) => p.stock > 0).length,
        soldOutProducts: products.filter((p) => p.stock <= 0).length,
        inventoryValue: products.reduce((sum, p) => sum + p.price * p.stock, 0),
        amountSold: orders
          .filter((o) => SOLD_STATUSES.has(o.status))
          .reduce((sum, o) => sum + Number(o.total), 0),
        piecesSold: orders
          .filter((o) => SOLD_STATUSES.has(o.status))
          .reduce(
            (sum, o) => sum + o.order_items.reduce((itemSum, i) => itemSum + i.quantity, 0),
            0
          ),
        referralCreditOwed: referralRes.totalOutstanding ?? 0,
        referrersOwed: referralRes.referrersOwed ?? 0,
      });
    }
    load();
  }, []);

  const cards = stats
    ? [
        { label: "Total product amount (stock value)", value: `₦${stats.inventoryValue.toLocaleString()}` },
        { label: "Amount sold", value: `₦${stats.amountSold.toLocaleString()}` },
        { label: "Pieces sold", value: stats.piecesSold },
        { label: "Total orders", value: stats.totalOrders },
        { label: "Paid orders", value: stats.paidOrders },
        { label: "Email/birthday signups", value: stats.totalSignups },
        { label: "Wholesale inquiries", value: stats.totalInquiries },
        { label: "Retail products listed", value: stats.totalProducts },
        { label: "Available", value: stats.availableProducts },
        { label: "Sold out", value: stats.soldOutProducts },
        {
          label: `Referral credit owed${stats.referrersOwed ? ` (${stats.referrersOwed} people)` : ""}`,
          value: `₦${stats.referralCreditOwed.toLocaleString()}`,
        },
      ]
    : [];

  return (
    <div>
      <h1 className="text-2xl font-bold">Retail Overview</h1>
      <p className="mt-1 text-sm text-neutral-500">
        Retail only - see{" "}
        <Link href="/admin/preorder" className="underline">
          Pre-order
        </Link>{" "}
        for pre-order stats.
      </p>
      {!stats ? (
        <p className="mt-4 text-sm text-neutral-500">Loading...</p>
      ) : (
        <div className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-5">
          {cards.map((c) => (
            <div key={c.label} className="rounded-xl border border-black/10 bg-white p-4">
              <p className="text-2xl font-bold">{c.value}</p>
              <p className="mt-1 text-xs text-neutral-500">{c.label}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
