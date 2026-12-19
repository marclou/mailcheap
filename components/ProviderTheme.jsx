"use client";

import { createContext, use, useEffect, useState } from "react";
import { ThemeProvider } from "next-themes";

const ForcedModeContext = createContext(() => {});

// A newsletter's website whose appearance gives everyone one mode forces it on the whole document, whatever the reader's
// device or choice (ModeForced). Its script marks it on the html element before the first paint, which the provider
// reads as it hydrates, so the page never shows the other mode first.
export default function ProviderTheme({ children }) {
	const [forcedMode, setForcedMode] = useState(readForcedMode);
	return (
		<ForcedModeContext value={setForcedMode}>
			<ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange forcedTheme={forcedMode}>
				{children}
			</ThemeProvider>
		</ForcedModeContext>
	);
}

// Keeps mode, light or dark, forced while it's on the page, and gives the reader theirs back once it's gone. Its script
// runs as the page loads, after next-themes' own; on a page reached without loading, the effect does it alone. The
// script is only text in the browser, where React would warn about a script it can't run.
export function ModeForced({ mode }) {
	const setForcedMode = use(ForcedModeContext);
	const value = mode === "dark" ? "dark" : "light";
	useEffect(() => {
		setForcedMode(value);
		return () => {
			delete document.documentElement.dataset.forcedMode;
			setForcedMode(undefined);
		};
	}, [value, setForcedMode]);
	return (
		<script
			type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
			suppressHydrationWarning
			dangerouslySetInnerHTML={{
				__html: `(function(root){root.dataset.forcedMode="${value}";root.classList.remove("light","dark");root.classList.add("${value}");root.style.colorScheme="${value}"})(document.documentElement)`,
			}}
		/>
	);
}

function readForcedMode() {
	if (typeof document === "undefined") return undefined;
	const mode = document.documentElement.dataset.forcedMode;
	return mode === "light" || mode === "dark" ? mode : undefined;
}

// A newsletter whose text direction is rtl marks the document so its website and the pages its emails link to read
// right to left. Same before-paint script pattern as ModeForced.
export function DirForced() {
	useEffect(() => {
		const root = document.documentElement;
		const previous = root.getAttribute("dir");
		root.setAttribute("dir", "rtl");
		return () => {
			if (previous) root.setAttribute("dir", previous);
			else root.removeAttribute("dir");
		};
	}, []);
	return (
		<script
			type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
			suppressHydrationWarning
			dangerouslySetInnerHTML={{
				__html: `(function(root){root.setAttribute("dir","rtl")})(document.documentElement)`,
			}}
		/>
	);
}
