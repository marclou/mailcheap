// Fired on the window once someone is about to sign out, so the support chat (SupportChat in
// components/SiteExtensions.jsx) forgets their conversation before anyone else signs in on this browser.
export const SIGN_OUT_EVENT = "mailcheap:sign-out";

// Tells the page the session is ending. The support chat listens and clears its identity; every sign-out path
// that can run in the browser calls this first.
export function announceSignOut() {
	window.dispatchEvent(new Event(SIGN_OUT_EVENT));
}

// Every way to sign out asks first: the buttons (ButtonSignout) and the account menu (MenuUser).
export function askToSignOut() {
	if (!window.confirm("Sign out of MailCheap?")) return false;
	announceSignOut();
	return true;
}
