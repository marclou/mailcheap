"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Send } from "lucide-react";
import { answerReviewQuestions } from "@/app/(app)/newsletters/actions";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/lib/toast";

const MAX_ANSWER_LENGTH = 1000;

// The questions MailCheap asked about a newsletter in review, each with its answer (components/CardSenderReview.jsx).
export default function FormSenderAnswers({ newsletterId, questions }) {
	const router = useRouter();
	const [answers, setAnswers] = useState(() => questions.map(() => ""));
	const [isPending, startTransition] = useTransition();
	const isComplete = answers.every((answer) => answer.trim());

	function submit(event) {
		event.preventDefault();
		startTransition(async () => {
			const result = await answerReviewQuestions(newsletterId, answers);
			if (result?.error) return toast.error(result.error);
			toast.success("Thanks, a person at MailCheap reads your answers next");
			router.refresh();
		});
	}

	return (
		<form onSubmit={submit} className="flex flex-col gap-3">
			{questions.map((question, index) => (
				<div key={index} className="flex flex-col gap-2">
					<Label htmlFor={`review-answer-${index}`} className="text-sm leading-snug font-medium text-pretty">
						{question}
					</Label>
					<Textarea
						id={`review-answer-${index}`}
						value={answers[index]}
						onChange={(event) => setAnswers((current) => current.map((answer, at) => (at === index ? event.target.value : answer)))}
						maxLength={MAX_ANSWER_LENGTH}
						rows={3}
						required
						className="bg-background"
					/>
				</div>
			))}
			<div>
				<Button type="submit" disabled={isPending || !isComplete}>
					{isPending ? <Loader2 className="animate-spin" /> : <Send data-icon="inline-start" />}
					Send answers
				</Button>
			</div>
		</form>
	);
}
