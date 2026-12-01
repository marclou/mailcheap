import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { ERROR_CODES, isPlanLimitCode } from "@/lib/account-state";
import { CHANGE_PLAN_PATH } from "@/lib/plans";
import { toast } from "@/lib/toast";
import { usePaywall } from "@/lib/use-paywall";

// Plan errors come with a way out: no plan opens the paywall, a plan limit opens the billing page's plans.
export function useToastError() {
	const router = useRouter();
	const paywall = usePaywall();
	return useCallback(
		(result) => {
			if (result?.code === ERROR_CODES.subscriptionRequired && paywall) return paywall.open();
			if (!isPlanLimitCode(result?.code)) return toast.error(result.error);
			return toast.error(result.error, { action: { label: "Upgrade", onClick: () => router.push(CHANGE_PLAN_PATH) } });
		},
		[router, paywall]
	);
}
