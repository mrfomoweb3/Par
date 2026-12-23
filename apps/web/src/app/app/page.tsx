import type { Metadata } from "next";
import { Dashboard } from "@/components/app/Dashboard";

export const metadata: Metadata = {
  title: "Treasury · Par",
  description: "Your stablecoins, their depeg risk, and what Par is doing about it.",
};

export default function AppPage() {
  return <Dashboard />;
}
