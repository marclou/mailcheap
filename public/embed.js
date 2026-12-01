// MailCheap's signup form for your site: put this tag where the form goes, or once on the page for a popup or slide-in.
// <script src="https://<server>/embed.js" data-form="<form id>" async></script>
(function () {
	var script = document.currentScript;
	var id = script && script.getAttribute("data-form");
	if (!id) return;
	var origin = new URL(script.src).origin;
	// lib/signup-form.js SIGNUP_FORM_TRIGGER_RULES
	var DELAY_MS = 5000;
	var SCROLL_SHARE = 0.5;
	var SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
	var LAYER = "2147483000";
	var key = "mailcheap:form:" + id;
	var preset = script.getAttribute("data-display");
	// A popup or slide-in this browser closed lately, or signed up from, doesn't even load.
	if (preset && preset !== "inline" && isSnoozed()) return;
	var box = document.createElement("div");
	var frame = document.createElement("iframe");
	frame.src = origin + "/embed/" + encodeURIComponent(id);
	frame.title = "Newsletter signup";
	frame.setAttribute("scrolling", "no");
	// The form's own color scheme (lib/signup-form-page.js): a frame whose scheme differs from its page's gets an opaque backdrop.
	frame.style.cssText = "display:block;width:100%;max-width:" + (script.getAttribute("data-width") || "480px") + ";height:50px;border:0;overflow:hidden;background:transparent;color-scheme:light dark";
	box.appendChild(frame);
	script.parentNode.insertBefore(box, script.nextSibling);

	var display = null;
	var isOpen = false;
	if (preset) setUp(preset, null);

	window.addEventListener("message", function (event) {
		var data = event.data;
		if (event.origin !== origin || event.source !== frame.contentWindow || !data) return;
		if (data.type === "mailcheap:height") {
			if (data.height > 0) frame.style.height = Math.min(Math.ceil(data.height), 2000) + "px";
			if (data.display && (data.display !== display || (display !== "inline" && !box.getAttribute("data-trigger")))) setUp(data.display, data.trigger);
		} else if (data.type === "mailcheap:close") {
			close(true);
		} else if (data.type === "mailcheap:joined") {
			remember("joined");
		}
	});

	// Inline sits where the tag is. A popup or slide-in waits out of sight, laid out so the frame knows its height, until
	// its trigger; a browser that closed it lately, or signed up, doesn't get it again.
	function setUp(next, trigger) {
		if (next === "inline") {
			display = next;
			box.style.cssText = "";
			frame.style.maxWidth = script.getAttribute("data-width") || "480px";
			return;
		}
		var isPopup = next === "popup";
		if (display !== next) {
			display = next;
			box.style.cssText = isPopup
				? "position:fixed;inset:0;z-index:" + LAYER + ";display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(9,9,11,.5);visibility:hidden;opacity:0;transition:opacity .2s ease,visibility .2s"
				: "position:fixed;right:16px;bottom:16px;z-index:" + LAYER + ";width:calc(100% - 32px);max-width:380px;visibility:hidden;opacity:0;transform:translateY(12px);transition:opacity .25s ease,transform .25s cubic-bezier(.2,.8,.2,1),visibility .25s";
			frame.style.maxWidth = isPopup ? "440px" : "100%";
			if (isOpen) show();
		}
		if (!trigger || box.getAttribute("data-trigger")) return;
		box.setAttribute("data-trigger", trigger);
		if (isSnoozed()) return;
		if (trigger === "exit" && window.matchMedia("(hover: hover)").matches) {
			document.addEventListener("mouseout", function onLeave(event) {
				if (event.relatedTarget || event.clientY > 0) return;
				document.removeEventListener("mouseout", onLeave);
				open();
			});
		} else if (trigger === "scroll" || trigger === "exit") {
			window.addEventListener("scroll", function onScroll() {
				var root = document.documentElement;
				if ((window.scrollY + window.innerHeight) / root.scrollHeight < SCROLL_SHARE) return;
				window.removeEventListener("scroll", onScroll);
				open();
			}, { passive: true });
		} else {
			setTimeout(open, DELAY_MS);
		}
	}

	function open() {
		if (isOpen || display === "inline" || isSnoozed()) return;
		isOpen = true;
		show();
		if (display === "popup") frame.focus();
	}

	function show() {
		box.style.visibility = "visible";
		box.style.opacity = "1";
		if (display === "slide-in") box.style.transform = "none";
	}

	function close(isSnooze) {
		if (!isOpen) return;
		isOpen = false;
		box.style.visibility = "hidden";
		box.style.opacity = "0";
		if (display === "slide-in") box.style.transform = "translateY(12px)";
		if (isSnooze) remember(String(Date.now()));
	}

	box.addEventListener("click", function (event) {
		if (display === "popup" && event.target === box) close(true);
	});
	document.addEventListener("keydown", function (event) {
		if (event.key === "Escape") close(true);
	});

	function remember(value) {
		try {
			if (localStorage.getItem(key) !== "joined") localStorage.setItem(key, value);
		} catch (error) {}
	}

	function isSnoozed() {
		try {
			var value = localStorage.getItem(key);
			return value === "joined" || (value !== null && Date.now() - Number(value) < SNOOZE_MS);
		} catch (error) {
			return false;
		}
	}
})();
