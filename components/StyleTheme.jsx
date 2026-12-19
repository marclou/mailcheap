import { preload } from "react-dom";
import { DirForced, ModeForced } from "@/components/ProviderTheme";
import { getFontPath } from "@/lib/theme-fonts";
import { getThemeFonts, getThemeStyleSheet, resolveTheme } from "@/lib/themes";

// A newsletter's theme over the whole page its subscribers see: the archive, an issue, the confirmation page. The
// body carries it, since dialogs render outside the page's layout. An appearance that gives everyone one mode puts it on
// the whole document, over the reader's own. rtl marks the document so the issue reads right to left.
export default function StyleTheme({ theme }) {
	const resolved = resolveTheme(theme);
	for (const font of getThemeFonts(resolved)) {
		preload(getFontPath(font), { as: "font", type: "font/woff2", crossOrigin: "anonymous" });
	}
	const styleSheet = getThemeStyleSheet(resolved);
	return (
		<>
			{styleSheet && <style dangerouslySetInnerHTML={{ __html: styleSheet }} />}
			{resolved.appearance !== "auto" && <ModeForced mode={resolved.appearance} />}
			{resolved.textDirection === "rtl" && <DirForced />}
		</>
	);
}
