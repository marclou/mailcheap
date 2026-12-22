"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { getContactOptions } from "@/app/(app)/contacts/actions";

const ContactOptions = createContext({ fields: [], tags: [] });

// The account's contact fields and the newsletter's tags, given once for every row of the contacts list. A contact's
// own page gives its newsletterId instead of tags: listing them reads every tagged contact of the newsletter, too much
// for each contact someone opens, so its tag editor reads them as it opens (useTagSuggestions).
export default function ProviderContactOptions({ fields, tags, newsletterId, children }) {
	return <ContactOptions.Provider value={{ fields, tags, newsletterId }}>{children}</ContactOptions.Provider>;
}

export function useContactOptions() {
	return useContext(ContactOptions);
}

// The newsletter's tags to offer, most used first: those given, or read once while the component is shown.
export function useTagSuggestions() {
	const { tags, newsletterId } = useContext(ContactOptions);
	const [read, setRead] = useState(null);

	useEffect(() => {
		if (tags) return;
		let isCurrent = true;
		getContactOptions(newsletterId).then((result) => isCurrent && setRead(result?.error ? [] : result.tags));
		return () => {
			isCurrent = false;
		};
	}, [tags, newsletterId]);

	return tags ?? read ?? [];
}
