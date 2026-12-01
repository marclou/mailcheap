import { keepPlan } from "@/app/(account)/billing/actions";
import ButtonSubmit from "@/components/ButtonSubmit";
import ShellBannerPlan from "@/components/ShellBannerPlan";
import { formatDate } from "@/lib/format";

// Across the top of every dashboard page while a canceled plan runs until its end (lib/plan-cancellation-rules.js),
// where BannerPlan would be: when it ends, and the click that keeps it.
export default function BannerPlanEnding({ account }) {
	return (
		<ShellBannerPlan>
			<div
				data-plan-bar
				role="status"
				className="sticky top-0 z-40 flex h-(--plan-bar-height) items-center justify-center gap-3 bg-foreground px-3 text-background sm:gap-4 sm:px-4"
			>
				<p className="min-w-0 truncate text-[13px] font-medium sm:text-sm">
					Your plan ends on {formatDate(account.cancelAt)}
					<span className="hidden font-normal text-background/60 md:inline"> · Then sending stops, and your website and forms go offline</span>
				</p>
				<form action={keepPlan}>
					<ButtonSubmit size="sm" variant="secondary">
						Keep my plan
					</ButtonSubmit>
				</form>
			</div>
		</ShellBannerPlan>
	);
}
