import HeaderPage from "@/components/HeaderPage";
import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
	return (
		<>
			<HeaderPage title="Automations">
				<Skeleton className="h-9 w-40 rounded-lg" />
			</HeaderPage>
			<ul aria-hidden="true" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
				{[0, 1, 2].map((index) => (
					<li key={index} className="flex flex-col gap-4 rounded-xl p-4 shadow-border">
						<span className="flex flex-col gap-2">
							<Skeleton className="h-4 w-32" />
							<Skeleton className="h-3.5 w-48" />
						</span>
						<Skeleton className="h-6 w-40" />
						<span className="grid grid-cols-3 gap-3">
							{[0, 1, 2].map((count) => (
								<span key={count} className="flex flex-col gap-1.5">
									<Skeleton className="h-6 w-10" />
									<Skeleton className="h-3 w-16" />
								</span>
							))}
						</span>
					</li>
				))}
			</ul>
		</>
	);
}
