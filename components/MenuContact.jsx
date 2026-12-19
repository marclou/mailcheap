"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Moon, MoreHorizontal, Pencil, Tag, Trash2, UserCheck, UserPlus, UserX } from "lucide-react";
import { deleteContact, setContactStatus } from "@/app/(app)/contacts/actions";
import DialogContactDetails from "@/components/DialogContactDetails";
import DialogContactTags from "@/components/DialogContactTags";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { getStatusChanges, getStatusLock, needsConsent } from "@/lib/contact-status";
import { toast } from "@/lib/toast";
import { useHasRole } from "@/lib/use-team-role";

// Deleted, they leave their status behind (lib/contacts.js).
const AFTER_DELETE = {
	unsubscribed: "They unsubscribed, so adding them again won't email them.",
	bounced: "Their address bounced, so adding it again won't email it.",
	complained: "They marked an email as spam, so adding them again won't email them.",
};

// Its fields and tags, the status changes lib/contact-status.js allows for this contact, then delete. firstName, fields,
// tags: what their dialogs edit. undeliverableReason: why the list hygiene stopped it, if it did. isOwnerDormant: the
// team made it dormant. returnLock: why it can't come back yet, after a block (lib/block-cleanup-rules.js).
export default function MenuContact({
	id,
	email,
	status,
	undeliverableReason,
	isOwnerDormant = false,
	returnLock = null,
	firstName = "",
	tags = [],
	fields = {},
}) {
	const [dialog, setDialog] = useState(null);
	const [isPending, startTransition] = useTransition();
	// Status changes and deleting are for the newsletter's admins.
	const isAdmin = useHasRole("admin");
	const lock = getStatusLock(status, undeliverableReason) ?? returnLock;
	const changes = getStatusChanges(status).filter((next) => !(returnLock && next === "active"));

	function change(nextStatus) {
		if (needsConsent(status, nextStatus, { isOwnerDormant })) return void setDialog("consent");
		startTransition(async () => {
			const result = await setContactStatus(id, nextStatus);
			if (result?.error) toast.error(result.error);
		});
	}

	function changeOpen(name) {
		return (open) => setDialog(open ? name : null);
	}

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={`Actions for ${email}`}
						disabled={isPending}
						className="relative z-10 text-muted-foreground hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground"
					>
						{isPending ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="min-w-44">
					<DropdownMenuItem onSelect={() => setDialog("details")}>
						<Pencil />
						Edit fields
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => setDialog("tags")}>
						<Tag />
						Edit tags
					</DropdownMenuItem>
					{isAdmin && (
						<>
							<DropdownMenuSeparator />
							{lock && <DropdownMenuLabel className="max-w-56 font-normal">{lock}.</DropdownMenuLabel>}
							{changes.map((nextStatus) => {
								const { label, icon: Icon } = getChangeItem(status, nextStatus, { isOwnerDormant });
								return (
									<DropdownMenuItem
										key={nextStatus}
										variant={nextStatus === "unsubscribed" ? "destructive" : "default"}
										onSelect={() => change(nextStatus)}
									>
										<Icon />
										{label}
									</DropdownMenuItem>
								);
							})}
							<DropdownMenuSeparator />
							<DropdownMenuItem variant="destructive" onSelect={() => setDialog("delete")}>
								<Trash2 />
								Delete contact
							</DropdownMenuItem>
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			<DialogContactDetails
				contact={{ id, email, firstName, fields }}
				isOpen={dialog === "details"}
				onOpenChange={changeOpen("details")}
			/>
			<DialogContactTags contact={{ id, email, tags }} isOpen={dialog === "tags"} onOpenChange={changeOpen("tags")} />
			<DialogConsentContact id={id} email={email} status={status} isOpen={dialog === "consent"} onOpenChange={changeOpen("consent")} />
			<DialogDeleteContact id={id} email={email} status={status} isOpen={dialog === "delete"} onOpenChange={changeOpen("delete")} />
		</>
	);
}

export function getChangeItem(from, to, { isOwnerDormant = false } = {}) {
	if (to === "unsubscribed") return { label: "Unsubscribe", icon: UserX };
	if (to === "dormant") return { label: "Mark as dormant", icon: Moon };
	if (from === "unsubscribed") return { label: "Resubscribe…", icon: UserPlus };
	return { label: needsConsent(from, to, { isOwnerDormant }) ? "Mark as active…" : "Mark as active", icon: UserCheck };
}

const CONSENT_COPY = {
	unsubscribed: {
		title: "Resubscribe this contact?",
		description: "unsubscribed. Once resubscribed, they get your next issues.",
		box: "They asked to get my emails again",
		button: "Resubscribe",
	},
	pending: {
		title: "Mark this contact as active?",
		description: "hasn't clicked your confirmation email. Once active, they get your next issues.",
		box: "They asked to get my emails",
		button: "Mark as active",
	},
	dormant: {
		title: "Mark this contact as active?",
		description: "went dormant without opening your emails. Once active, they get your next issues.",
		box: "They asked to get my emails",
		button: "Mark as active",
	},
};

// Before resubscribing someone, making active someone who never clicked the confirmation email, or bringing back
// someone MailCheap made dormant.
export function DialogConsentContact({ id, email, status, isOpen, onOpenChange }) {
	const [formKey, setFormKey] = useState(0);

	function changeOpen(open) {
		onOpenChange(open);
		if (!open) setFormKey((key) => key + 1);
	}

	return (
		<Dialog open={isOpen} onOpenChange={changeOpen}>
			<DialogContent className="sm:max-w-sm">
				<FormConsent key={formKey} id={id} email={email} status={status} onDone={() => changeOpen(false)} />
			</DialogContent>
		</Dialog>
	);
}

function FormConsent({ id, email, status, onDone }) {
	const [hasConsent, setHasConsent] = useState(false);
	const [isSaving, startSaving] = useTransition();
	const copy = CONSENT_COPY[status] ?? CONSENT_COPY.pending;

	function save(event) {
		event.preventDefault();
		startSaving(async () => {
			const result = await setContactStatus(id, "active", true);
			if (result?.error) return void toast.error(result.error);
			onDone();
			toast.success(status === "unsubscribed" ? `${email} resubscribed` : `${email} is active`);
		});
	}

	return (
		<form onSubmit={save} className="flex flex-col gap-4">
			<DialogHeader>
				<DialogTitle>{copy.title}</DialogTitle>
				<DialogDescription>
					<span className="font-medium wrap-anywhere text-foreground">{email}</span> {copy.description} No email goes out now.
				</DialogDescription>
			</DialogHeader>
			<label className="flex items-start gap-2.5 text-sm">
				<input
					type="checkbox"
					checked={hasConsent}
					onChange={(event) => setHasConsent(event.target.checked)}
					required
					className="mt-0.5 size-4 shrink-0 accent-foreground"
				/>
				{copy.box}
			</label>
			<DialogFooter>
				<DialogClose asChild>
					<Button type="button" variant="outline">
						Cancel
					</Button>
				</DialogClose>
				<Button type="submit" disabled={!hasConsent || isSaving} className="min-w-28">
					{isSaving ? <Loader2 className="animate-spin" /> : copy.button}
				</Button>
			</DialogFooter>
		</form>
	);
}

// redirectTo: where to go once it's deleted, from the contact's own page.
export function DialogDeleteContact({ id, email, status, isOpen, onOpenChange, onCloseAutoFocus, redirectTo }) {
	const router = useRouter();
	const [isDeleting, startDeleting] = useTransition();

	function remove() {
		startDeleting(async () => {
			const result = await deleteContact(id);
			if (result?.error) return void toast.error(result.error);
			onOpenChange(false);
			toast.success("Contact deleted");
			if (redirectTo) router.replace(redirectTo);
		});
	}

	return (
		<Dialog open={isOpen} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-sm" onCloseAutoFocus={onCloseAutoFocus}>
				<DialogHeader>
					<DialogTitle>Delete this contact?</DialogTitle>
					<DialogDescription>
						<span className="font-medium wrap-anywhere text-foreground">{email}</span> leaves your contacts.{" "}
						{AFTER_DELETE[status] ?? "They can be added again later."}
					</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<DialogClose asChild>
						<Button variant="outline">Cancel</Button>
					</DialogClose>
					<Button variant="destructive" onClick={remove} disabled={isDeleting} className="min-w-20">
						{isDeleting ? <Loader2 className="animate-spin" /> : "Delete"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
