"use client";

import { usePathname } from "next/navigation";

// The layout doesn't render again on navigation, so the path is read here: billing and its cancel page already show the
// plan and what to do with it.
export default function ShellBannerPlan({ children }) {
	const pathname = usePathname() ?? "";
	return pathname === "/billing" || pathname.startsWith("/billing/") ? null : children;
}
