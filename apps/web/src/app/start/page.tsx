import type { Metadata } from "next";
import { Onboarding } from "@/components/app/Onboarding";

export const metadata: Metadata = {
  title: "Get started · Par",
  description: "Create a passkey account, get test dollars, set limits and hire Par.",
};

export default function StartPage() {
  return <Onboarding />;
}
