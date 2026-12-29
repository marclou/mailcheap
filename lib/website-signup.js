// Whether the website's signup forms ask for a first name above the email, off until its owner picks another: optional
// lets readers leave it empty. The forms for other sites have their own switch (lib/signup-form.js askFirstName).
export const WEBSITE_FIRST_NAME_OPTIONS = [
	{ value: "off", label: "Off" },
	{ value: "optional", label: "Optional" },
	{ value: "required", label: "Required" },
];
export const WEBSITE_FIRST_NAME_CHOICES = WEBSITE_FIRST_NAME_OPTIONS.map(({ value }) => value);

export function readWebsiteFirstName(newsletter) {
	const choice = newsletter?.websiteFirstName;
	return WEBSITE_FIRST_NAME_CHOICES.includes(choice) ? choice : "off";
}
