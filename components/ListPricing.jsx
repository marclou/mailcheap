import { PricingNote } from "@/components/SiteExtensions";
import SliderPricing from "@/components/SliderPricing";
import TextContactUs from "@/components/TextContactUs";
import { getPricing } from "@/lib/pricing";
import { siteExtensions } from "@/lib/site-extensions";
import { findPlansOnSale } from "@/lib/stripe";

// The plans on sale on the public pages and the billing page: a slider across them, with what every plan includes and,
// before a plan, the marketing site's note. initialPlanId and initialPeriod: where the slider starts, on the billing page
// the account's plan or the one its list fits. subscribers: active contacts, for the plan-fit note. current and action:
// SliderPricing's.
export default async function ListPricing({ initialPlanId, initialPeriod, current, action, subscribers = 0 }) {
	const plans = await findPlansOnSale();

	return (
		<div className="flex flex-col gap-4">
			<SliderPricing
				{...getPricing(initialPlanId, plans)}
				initialPeriod={initialPeriod}
				current={current}
				action={action}
				subscribers={subscribers}
				supportChatPath={siteExtensions.supportChatPath}
			>
				{PricingNote && !current && <PricingNote />}
			</SliderPricing>
			<TextContactUs emails={plans.at(-1).emailsPerMonth} className="mt-4" />
		</div>
	);
}
