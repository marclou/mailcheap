"use client";

import "@xyflow/react/dist/base.css";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import Link from "next/link";
import { Background, BackgroundVariant, Panel, ReactFlow, ReactFlowProvider, useReactFlow } from "@xyflow/react";
import { ChevronLeft, CircleAlert, Loader2, Maximize, Minus, MoreHorizontal, Plus, Redo2, Trash2, Undo2, Users } from "lucide-react";
import { deleteAutomation, saveAutomation, sendAutomationTest, turnOffAutomation, turnOnAutomation } from "@/app/(app)/automations/actions";
import BadgeStatus from "@/components/BadgeStatus";
import { BRANCH_PLUS_OFFSET, EDGE_TYPES, NODE_SIZES, NODE_TYPES, PROBLEM_TONES, STEP_LOOKS } from "@/components/NodesAutomation";
import PanelAutomationStep from "@/components/PanelAutomationStep";
import SheetAutomationPeople from "@/components/SheetAutomationPeople";
import StatusSaved from "@/components/StatusSaved";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
	AUTOMATION_LIMITS,
	MAX_CONDITION_DEPTH,
	TRIGGER_LABELS,
	cleanLink,
	countConditionLevels,
	describeAction,
	describeCheck,
	describeWait,
	findAutomationProblems,
	findNextStop,
	fromStepTree,
	getEmailNumber,
	getEmailsSizeProblem,
	getListDepth,
	getWaitAnchor,
	listChildren,
	listEmails,
	toStepTree,
} from "@/lib/automation-rules";
import { getCanvasKeyAction } from "@/lib/canvas-keys";
import { formatCount, formatNumber } from "@/lib/format";
import { toast } from "@/lib/toast";
import { useAutosave } from "@/lib/use-autosave";
import { useCollapsedSidebar } from "@/lib/use-collapsed-sidebar";
import { usePaywall } from "@/lib/use-paywall";
import { useUndo } from "@/lib/use-undo";
import { cn } from "@/lib/utils";

const GAP = 56;
// Between a condition's two branches, and the extra room its branches start with, for their names.
const COLUMN_GAP = 40;
const BRANCH_DROP = 32;
const SLOT_ID = "slot";
const TOP_SPACE = 40;
// On a phone, the path starts under the palette, which sits above it at the top left.
const TOP_SPACE_SMALL = 96;
// The panel docked on the right, which a selected node moves out from under.
const PANEL_WIDTH = 576;
// The slot a drag opened stays where it is until another place is clearly nearer: opening it moves the steps around it.
const SLOT_STICKINESS = 40;
// The steps a drag moves along the path: a condition holds its branches where it is.
const MOVABLE_TYPES = ["email", "wait", "action"];

// An automation's builder: who enters it, then its steps down a path on a canvas that pans and zooms, each condition
// splitting it in two branches side by side. Steps come from the palette, dragged onto the path or added after the step
// selected, or from a + on the path; an email, a wait or an action dragged along it moves there, the path opening where it
// would land.
// Clicking a step edits it in the panel; everything saves as it changes.
export default function CanvasAutomation(props) {
	return (
		<ReactFlowProvider>
			<Builder {...props} />
		</ReactFlowProvider>
	);
}

function Builder({ automation, newsletter, previewNewsletter, sender, segments, tags, contactFields, testRecipients, isSendingEnabled, confirms }) {
	useCollapsedSidebar();
	const paywall = usePaywall();
	const flow = useReactFlow();
	const containerRef = useRef(null);
	const { value: values, setValue: setValues, undo, redo, canUndo, canRedo, revision } = useUndo(() => toValues(automation), isSameShape);
	const [server, setServer] = useState(automation);
	const [selectedId, setSelectedId] = useState(null);
	const [drag, setDrag] = useState(null);
	const [drop, setDrop] = useState(null);
	const [ghost, setGhost] = useState(null);
	const [removing, setRemoving] = useState(null);
	const [isPeopleOpen, setIsPeopleOpen] = useState(false);
	const [isDeleteOpen, setIsDeleteOpen] = useState(false);
	const [isSwitching, startSwitching] = useTransition();
	const [isDeleting, startDeleting] = useTransition();
	const isOn = server.status === "on";

	// The size is checked here too: the save's request stops at 1 MB, before the server could say what's wrong.
	const save = useCallback(
		async (snapshot) => {
			const sizeProblem = getEmailsSizeProblem(listEmails(snapshot.steps).map(({ content }) => content));
			if (sizeProblem) return { error: sizeProblem };
			const result = await saveAutomation(automation.id, toInput(snapshot));
			if (result?.error) return result;
			setServer(result.automation);
			return null;
		},
		[automation.id]
	);
	const { isSaving, savedAt, error, flush } = useAutosave(values, save);
	useEffect(() => {
		if (error) toast.error(error);
	}, [error]);

	const problems = useMemo(
		() => findAutomationProblems({ trigger: values.trigger, steps: values.steps, fields: contactFields }),
		[values, contactFields]
	);
	const known = useMemo(() => new Map(fromStepTree(server.steps).map((step) => [step.id, step])), [server.steps]);
	const segmentNames = useMemo(() => new Map(segments.map(({ id, name }) => [id, name])), [segments]);
	const fields = useMemo(() => new Map(contactFields.map((field) => [field.key, field])), [contactFields]);

	const changeSteps = useCallback((change) => setValues((current) => ({ ...current, steps: change(current.steps) })), [setValues]);

	// A condition with steps in its branches goes with them, once that's confirmed.
	const removeStep = useCallback(
		(id, { isConfirmed = false } = {}) => {
			if (!values.steps.some((step) => step.id === id)) return;
			const removed = collectSubtree(values.steps, id);
			if (removed.size > 1 && !isConfirmed) return void setRemoving({ id, count: removed.size - 1 });
			changeSteps((steps) => steps.filter((step) => !removed.has(step.id)));
			setSelectedId((current) => (removed.has(current) ? null : current));
		},
		[changeSteps, values.steps]
	);

	// A new email opens to be written, a new wait to be timed, a new condition to pick what it checks, and a new action to
	// pick what it changes.
	const insertStep = useCallback(
		(place, type) => {
			if (type === "email" && listEmails(values.steps).length >= AUTOMATION_LIMITS.emails) {
				return void toast.error(`An automation has ${AUTOMATION_LIMITS.emails} emails at most`);
			}
			if (values.steps.length >= AUTOMATION_LIMITS.steps) return void toast.error(`An automation has ${AUTOMATION_LIMITS.steps} steps at most`);
			if (type === "condition" && !canSplitAt(values.steps, place)) {
				return void toast.error(`Conditions go ${MAX_CONDITION_DEPTH} deep at most`, { description: "Add this one higher up the path." });
			}
			const step = newStep(type);
			const spacers = [newStep("wait"), newStep("wait")];
			changeSteps((steps) => (type === "condition" ? withSplit(steps, place, step) : withWaits(steps, place, step, spacers)));
			setSelectedId(step.id);
		},
		[changeSteps, values.steps]
	);

	const moveStep = useCallback(
		(id, place) =>
			changeSteps((steps) => {
				const step = steps.find((item) => item.id === id);
				return step ? insertIntoList(steps.filter((item) => item.id !== id), place, [step]) : steps;
			}),
		[changeSteps]
	);

	const changeStep = useCallback(
		(id, changes) => changeSteps((steps) => steps.map((step) => (step.id === id ? { ...step, ...changes } : step))),
		[changeSteps]
	);

	// While a step is dragged it leaves the path, which closes behind it; the slot shows where it would land.
	const shownSteps = useMemo(() => {
		const rest = drag ? values.steps.filter((step) => step.id !== drag.id) : values.steps;
		return drop ? insertIntoList(rest, drop, [{ id: SLOT_ID, type: "slot", slotType: drop.type }]) : rest;
	}, [values.steps, drag, drop]);

	const trigger = useMemo(() => {
		const segmentName = values.trigger.segment ? (segmentNames.get(values.trigger.segment) ?? null) : null;
		const problem = problems.find(({ stepId, message }) => !stepId && message !== "Add an email")?.message ?? null;
		return { ...describeTriggerNode(values.trigger, segmentName, confirms), type: values.trigger.type, isOn, entered: server.people.entered, problem };
	}, [values.trigger, segmentNames, confirms, isOn, server.people.entered, problems]);

	const context = useMemo(
		() => ({ trigger, known, problems, segmentNames, fields, isOn, finished: server.people.finished, onRemove: removeStep, onInsert: insertStep }),
		[trigger, known, problems, segmentNames, fields, isOn, server.people.finished, removeStep, insertStep]
	);
	const layout = useMemo(() => layoutFlow({ ...context, steps: shownSteps, isDragging: Boolean(drag || drop) }), [context, shownSteps, drag, drop]);
	// The step being dragged keeps its own card, number included, where the pointer has it.
	const lifted = useMemo(() => {
		if (!drag) return null;
		const node = layoutFlow({ ...context, steps: values.steps }).nodes.find(({ id }) => id === drag.id);
		return node ? { ...node, position: drag.position, dragging: true, zIndex: 1000 } : null;
	}, [context, values.steps, drag]);
	const nodes = useMemo(() => {
		const laidOut = layout.nodes.map((node) => ({ ...node, selected: node.id === selectedId }));
		return lifted ? [...laidOut, lifted] : laidOut;
	}, [layout, lifted, selectedId]);

	const onNodesChange = useCallback((changes) => {
		for (const change of changes) {
			if (change.type === "position" && change.position && change.dragging) {
				setDrag((current) => (current?.id === change.id ? { ...current, position: change.position } : current));
			}
		}
	}, []);

	function openDrop(place, type) {
		if (!place) return;
		setDrop((current) => (isSamePlace(current, place) && current.type === type ? current : { parentId: place.parentId, branch: place.branch, index: place.index, type }));
	}

	function startNodeDrag(_event, node) {
		if (!MOVABLE_TYPES.includes(node.type)) return;
		const step = values.steps.find((item) => item.id === node.id);
		if (!step) return;
		setDrag({ id: node.id, position: node.position });
		setDrop({ parentId: step.parentId, branch: step.branch, index: listChildren(values.steps, step.parentId, step.branch).indexOf(step), type: node.type });
	}

	function dragNode(_event, node) {
		if (!drag) return;
		const size = NODE_SIZES[node.type];
		const point = { x: node.position.x + size.width / 2, y: node.position.y + size.height / 2 };
		openDrop(findDropPlace(layout.places, point, node.type, values.steps), node.type);
	}

	function stopNodeDrag() {
		if (drag && drop) moveStep(drag.id, drop);
		setDrag(null);
		setDrop(null);
	}

	// A step dragged from the palette, with pointer events so a mouse, a trackpad and a finger all do it: a card follows the
	// pointer, and over the canvas the path opens where it would land. Without moving, it's a click.
	const layoutRef = useRef(layout);
	const dropRef = useRef(drop);
	const stepsRef = useRef(values.steps);
	const wasDraggedRef = useRef(false);
	useEffect(() => {
		layoutRef.current = layout;
		dropRef.current = drop;
		stepsRef.current = values.steps;
	}, [layout, drop, values.steps]);

	function startPaletteDrag(event, type) {
		if (event.button !== 0) return;
		const start = { x: event.clientX, y: event.clientY };
		let isDragging = false;
		const isOverCanvas = ({ clientX, clientY }) => {
			const rect = containerRef.current?.getBoundingClientRect();
			return Boolean(rect) && clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
		};
		const findPlace = ({ clientX, clientY }) =>
			findDropPlace(layoutRef.current.places, flow.screenToFlowPosition({ x: clientX, y: clientY }), type, stepsRef.current);
		const move = (moveEvent) => {
			if (!isDragging && Math.hypot(moveEvent.clientX - start.x, moveEvent.clientY - start.y) < 4) return;
			isDragging = true;
			wasDraggedRef.current = true;
			setGhost({ type, x: moveEvent.clientX, y: moveEvent.clientY });
			if (!isOverCanvas(moveEvent)) return setDrop(null);
			openDrop(findPlace(moveEvent), type);
		};
		// Where it lands is read from where it's let go, which a quick drag may reach in a single move.
		const end = (endEvent) => {
			document.removeEventListener("pointermove", move);
			document.removeEventListener("pointerup", end);
			document.removeEventListener("pointercancel", end);
			setGhost(null);
			setDrop(null);
			if (!isDragging || endEvent.type !== "pointerup" || !isOverCanvas(endEvent)) return;
			const place = dropRef.current ?? findPlace(endEvent);
			if (place) insertStep(place, type);
		};
		document.addEventListener("pointermove", move);
		document.addEventListener("pointerup", end);
		document.addEventListener("pointercancel", end);
	}

	function clickPalette(type) {
		if (wasDraggedRef.current) {
			wasDraggedRef.current = false;
			return;
		}
		insertStep(findClickPlace(values.steps, selectedId), type);
	}

	const selection = useMemo(() => getSelection(selectedId, values, known, problems), [selectedId, values, known, problems]);

	// The path slides left from under the panel while a node is selected, and back to the middle once it closes; it only
	// moves up or down to bring the selected node into view.
	useEffect(() => {
		const container = containerRef.current;
		if (!container || container.clientWidth < 900) return;
		const { x, y, zoom } = flow.getViewport();
		const duration = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 300;
		const node = selectedId ? layout.nodes.find((item) => item.id === selectedId) : null;
		if (!node) return void flow.setViewport({ x: container.clientWidth / 2, y, zoom }, { duration });
		const center = node.position.x + node.width / 2;
		const left = (node.position.x * zoom) + x;
		const right = ((node.position.x + node.width) * zoom) + x;
		const isClear = left >= 16 && right <= container.clientWidth - PANEL_WIDTH - 16;
		const top = node.position.y * zoom + y;
		const bottom = (node.position.y + node.height) * zoom + y;
		const isInView = top >= 16 && bottom <= container.clientHeight - 16;
		flow.setViewport(
			{
				x: isClear ? x : (container.clientWidth - PANEL_WIDTH) / 2 - center * zoom,
				y: isInView ? y : container.clientHeight / 2 - (node.position.y + node.height / 2) * zoom,
				zoom,
			},
			{ duration }
		);
		// Only when another node is picked, not as it's edited.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [selectedId]);

	useEffect(() => {
		function onKeyDown(event) {
			const action = getCanvasKeyAction(event, { hasSelection: Boolean(selectedId), canDelete: Boolean(selectedId) && selectedId !== "trigger" });
			if (action === "deselect") return void setSelectedId(null);
			if (!action) return;
			event.preventDefault();
			if (action === "undo") undo();
			if (action === "redo") redo();
			if (action === "delete") removeStep(selectedId);
		}
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [selectedId, removeStep, undo, redo]);

	function placeAtTop(instance) {
		const width = containerRef.current?.clientWidth ?? 1000;
		instance.setViewport({ x: width / 2, y: width < 768 ? TOP_SPACE_SMALL : TOP_SPACE, zoom: 1 });
	}

	function switchOn() {
		if (paywall && !paywall.hasPlan) return paywall.open("automation");
		if (problems.length > 0) {
			const [first] = problems;
			setSelectedId(first.stepId ?? (first.message === "Add an email" ? null : "trigger"));
			return void toast.error(first.message, { description: problems.length > 1 ? `And ${problems.length - 1} more to fix before it can go on.` : undefined });
		}
		startSwitching(async () => {
			if (!(await flush())) return;
			const result = await turnOnAutomation(automation.id);
			if (result.error) {
				if (result.code === "subscription_required") return paywall?.open("automation");
				return void toast.error(result.error);
			}
			setServer(result.automation);
			const notes = [
				result.automation.welcomeTurnedOff && "Your welcome email is off: its first email welcomes new subscribers now.",
				result.automation.heldEmails?.length > 0 && "An email is in review: the people who reach it wait until it's approved.",
			].filter(Boolean);
			toast.success("Automation on", { description: notes.join(" ") || "Everyone it starts for from now on gets its emails." });
		});
	}

	function switchOff() {
		startSwitching(async () => {
			const result = await turnOffAutomation(automation.id);
			if (result.error) return void toast.error(result.error);
			setServer(result.automation);
			toast.success("Automation off", { description: "Nobody new enters, and the people in it wait where they are." });
		});
	}

	function remove() {
		startDeleting(async () => {
			const result = await deleteAutomation(automation.id);
			if (result?.error) toast.error(result.error);
		});
	}

	const people = server.people;
	return (
		<div data-automation-canvas className="flex h-[calc(100dvh-var(--plan-bar-height)-3.5rem)] flex-col md:h-[calc(100dvh-var(--plan-bar-height))]">
			<header className="flex h-16 shrink-0 items-center gap-2 border-b border-border/60 bg-background px-3 md:gap-3 md:px-5">
				<Link
					href="/automations"
					aria-label="Back to automations"
					className="grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
				>
					<ChevronLeft className="size-5" />
				</Link>
				<input
					value={values.name}
					onChange={(event) => setValues((current) => ({ ...current, name: event.target.value }))}
					maxLength={AUTOMATION_LIMITS.name}
					placeholder="Untitled automation"
					aria-label="Name"
					className="h-9 min-w-0 flex-1 rounded-lg bg-transparent px-2 text-lg font-semibold tracking-tight outline-none transition-colors duration-150 placeholder:text-muted-foreground hover:bg-muted/60 focus:bg-muted/60 md:max-w-80"
				/>
				<BadgeStatus
					status={isOn ? "active" : server.pauseReason ? "paused" : "off"}
					label={isOn ? "On" : server.pauseReason ? "Turned off" : "Off"}
					className="max-sm:hidden"
				/>
				<span className="ml-auto flex items-center gap-2">
					<span className="hidden sm:block">{isSaving ? <span className="text-xs text-muted-foreground">Saving…</span> : <StatusSaved savedAt={savedAt} />}</span>
					<Button variant="ghost" onClick={() => setIsPeopleOpen(true)} className="max-sm:px-2">
						<Users />
						<span className="max-sm:sr-only">People</span>
						<span className="text-muted-foreground tabular-nums">{formatNumber(people.inProgress)}</span>
					</Button>
					{isOn ? (
						<Button variant="outline" onClick={switchOff} disabled={isSwitching}>
							{isSwitching && <Loader2 className="animate-spin" />}
							Turn off
						</Button>
					) : (
						<Button onClick={switchOn} disabled={isSwitching}>
							{isSwitching && <Loader2 className="animate-spin" />}
							Turn on
						</Button>
					)}
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button variant="ghost" size="icon" aria-label="More">
								<MoreHorizontal />
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" className="min-w-52">
							<DropdownMenuItem variant="destructive" onSelect={() => setIsDeleteOpen(true)}>
								<Trash2 />
								Delete automation
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</span>
			</header>
			{!isOn && server.pauseReason && (
				<p role="status" className={cn("flex items-start gap-2 border-b border-border/60 px-5 py-2.5 text-sm text-pretty", PROBLEM_TONES.warning)}>
					<CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
					It turned itself off: {server.pauseReason}. The people in it wait where they are until you turn it back on.
				</p>
			)}
			<div ref={containerRef} className="relative min-h-0 flex-1 bg-muted/30">
				<ReactFlow
					nodes={nodes}
					edges={layout.edges}
					nodeTypes={NODE_TYPES}
					edgeTypes={EDGE_TYPES}
					onNodesChange={onNodesChange}
					onNodeDragStart={startNodeDrag}
					onNodeDrag={dragNode}
					onNodeDragStop={stopNodeDrag}
					onNodeClick={(_event, node) => node.type !== "end" && node.type !== "slot" && setSelectedId(node.id)}
					onPaneClick={() => setSelectedId(null)}
					onInit={placeAtTop}
					nodesConnectable={false}
					edgesFocusable={false}
					deleteKeyCode={null}
					selectionKeyCode={null}
					multiSelectionKeyCode={null}
					panOnScroll
					zoomOnScroll={false}
					zoomOnDoubleClick={false}
					minZoom={0.3}
					maxZoom={1.5}
					nodeDragThreshold={4}
					className="automation-canvas"
				>
					<Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color="color-mix(in oklab, var(--foreground) 16%, transparent)" />
					<Panel position="top-left" className="m-3! md:m-4!">
						<Palette onPointerDown={startPaletteDrag} onClick={clickPalette} hasProblems={problems.length > 0 && !isOn} problemCount={problems.length} />
					</Panel>
					<Panel position="bottom-left" className="m-3! flex items-end gap-2 md:m-4!">
						<Zoom />
						<History onUndo={undo} onRedo={redo} canUndo={canUndo} canRedo={canRedo} />
					</Panel>
				</ReactFlow>
				{selection && (
					<PanelAutomationStep
						selection={selection}
						revision={revision}
						onClose={() => setSelectedId(null)}
						automationId={automation.id}
						trigger={values.trigger}
						onTriggerChange={(changes) => setValues((current) => ({ ...current, trigger: { ...current.trigger, ...changes } }))}
						onStepChange={changeStep}
						onRemove={removeStep}
						onSendTest={sendTest}
						segments={segments}
						tags={tags}
						confirms={confirms}
						newsletter={newsletter}
						previewNewsletter={previewNewsletter}
						sender={sender}
						contactFields={contactFields}
						testRecipients={testRecipients}
						isSendingEnabled={isSendingEnabled}
					/>
				)}
			</div>
			{ghost && <GhostStep {...ghost} />}
			<SheetAutomationPeople
				automationId={automation.id}
				people={people}
				isOpen={isPeopleOpen}
				onOpenChange={setIsPeopleOpen}
				onRemoved={() =>
					setServer((current) => ({
						...current,
						people: { ...current.people, inProgress: Math.max(0, current.people.inProgress - 1), exited: current.people.exited + 1 },
					}))
				}
			/>
			<Dialog open={Boolean(removing)} onOpenChange={(isOpen) => !isOpen && setRemoving(null)}>
				<DialogContent className="sm:max-w-sm">
					<DialogHeader>
						<DialogTitle>Delete this condition?</DialogTitle>
						<DialogDescription>
							Its branches go with it: {formatCount(removing?.count ?? 0, "step")}. The people waiting in them reach the end of their path.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<DialogClose asChild>
							<Button variant="outline">Cancel</Button>
						</DialogClose>
						<Button
							variant="destructive"
							onClick={() => {
								removeStep(removing.id, { isConfirmed: true });
								setRemoving(null);
							}}
						>
							Delete
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			<Dialog open={isDeleteOpen} onOpenChange={setIsDeleteOpen}>
				<DialogContent className="sm:max-w-sm">
					<DialogHeader>
						<DialogTitle>Delete this automation?</DialogTitle>
						<DialogDescription>
							It stops, and the {formatNumber(people.inProgress)} {people.inProgress === 1 ? "person" : "people"} on their way through it get none of its next
							emails. The emails it sent stay on each contact&apos;s page.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<DialogClose asChild>
							<Button variant="outline">Cancel</Button>
						</DialogClose>
						<Button variant="destructive" onClick={remove} disabled={isDeleting}>
							{isDeleting ? <Loader2 className="animate-spin" /> : "Delete"}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);

	async function sendTest(id, stepId, testValues) {
		if (!(await flush())) return { error: "Save the email first" };
		return sendAutomationTest(id, stepId, testValues);
	}
}

// The steps a user can drag onto the path, or click to add after the step selected, or at the end of the path.
function Palette({ onPointerDown, onClick, hasProblems, problemCount }) {
	return (
		<div className="flex w-56 flex-col gap-1 rounded-2xl bg-background/95 p-2 shadow-float backdrop-blur-sm max-md:w-auto max-md:flex-row">
			<p className="px-2 pt-1 pb-1.5 text-xs text-muted-foreground max-md:sr-only">Drag onto the path, or click</p>
			{Object.entries(STEP_LOOKS).map(([type, look]) => (
				<button
					key={type}
					type="button"
					onPointerDown={(event) => onPointerDown(event, type)}
					onClick={() => onClick(type)}
					aria-label={`Add ${look.label.toLowerCase()}`}
					className="group flex cursor-grab touch-none items-center gap-2.5 rounded-xl p-2 text-left transition-[background-color,scale] duration-150 select-none hover:bg-muted active:scale-[0.97] active:cursor-grabbing"
				>
					<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-foreground transition-transform duration-200 group-hover:-rotate-6">
						<look.icon className="size-4" />
					</span>
					<span className="flex min-w-0 flex-col max-md:sr-only">
						<span className="text-sm font-medium">{look.label}</span>
						<span className="truncate text-xs text-muted-foreground">{look.description}</span>
					</span>
				</button>
			))}
			{hasProblems && (
				<p className={cn("mt-1 flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium whitespace-nowrap max-md:hidden", PROBLEM_TONES.warning)}>
					<CircleAlert className="size-3.5 shrink-0" aria-hidden="true" />
					{problemCount === 1 ? "1 thing to fix" : `${problemCount} things to fix`}
				</p>
			)}
		</div>
	);
}

// The step being dragged from the palette, under the pointer: a card picked up, tilted a little.
function GhostStep({ type, x, y }) {
	const look = STEP_LOOKS[type];
	return (
		<div
			aria-hidden="true"
			style={{ left: x, top: y }}
			className="pointer-events-none fixed z-50 flex -translate-x-1/2 -translate-y-1/2 -rotate-3 items-center gap-2.5 rounded-xl bg-background py-2 pr-4 pl-2 shadow-float"
		>
			<span className="grid size-8 place-items-center rounded-lg bg-muted text-foreground">
				<look.icon className="size-4" />
			</span>
			<span className="text-sm font-medium">{look.label}</span>
		</div>
	);
}

function Zoom() {
	const flow = useReactFlow();
	const isReduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	const duration = () => (isReduced() ? 0 : 200);
	const buttons = [
		{ label: "Zoom in", icon: Plus, onClick: () => flow.zoomIn({ duration: duration() }) },
		{ label: "Zoom out", icon: Minus, onClick: () => flow.zoomOut({ duration: duration() }) },
		{ label: "Fit the whole automation", icon: Maximize, onClick: () => flow.fitView({ padding: 0.15, maxZoom: 1, duration: duration() * 1.5 }) },
	];
	return (
		<div className="flex flex-col rounded-xl bg-background/95 p-1 shadow-float backdrop-blur-sm">
			{buttons.map(({ label, icon: Icon, onClick }) => (
				<button
					key={label}
					type="button"
					aria-label={label}
					title={label}
					onClick={onClick}
					className="grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
				>
					<Icon className="size-4" />
				</button>
			))}
		</div>
	);
}

// Undo and redo, with their keys: ⌘Z and ⇧⌘Z on a Mac, Ctrl Z and Ctrl Y elsewhere, which do the same.
function History({ onUndo, onRedo, canUndo, canRedo }) {
	const isMac = useSyncExternalStore(subscribeToNothing, isMacPlatform, () => true);
	const buttons = [
		{ label: "Undo", keys: isMac ? "⌘Z" : "Ctrl Z", shortcut: isMac ? "Meta+Z" : "Control+Z", icon: Undo2, onClick: onUndo, isEnabled: canUndo },
		{ label: "Redo", keys: isMac ? "⇧⌘Z" : "Ctrl Y", shortcut: isMac ? "Meta+Shift+Z" : "Control+Y", icon: Redo2, onClick: onRedo, isEnabled: canRedo },
	];
	return (
		<div className="flex rounded-xl bg-background/95 p-1 shadow-float backdrop-blur-sm">
			{buttons.map(({ label, keys, shortcut, icon: Icon, onClick, isEnabled }) => (
				<Tooltip key={label}>
					<TooltipTrigger asChild>
						<button
							type="button"
							aria-label={label}
							aria-keyshortcuts={shortcut}
							onClick={onClick}
							disabled={!isEnabled}
							className="grid size-8 place-items-center rounded-lg text-muted-foreground transition-[color,background-color,opacity] duration-150 hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
						>
							<Icon className="size-4" />
						</button>
					</TooltipTrigger>
					<TooltipContent side="top">
						{label}
						<kbd data-slot="kbd" className="inline-flex h-5 items-center bg-background/20 px-1 font-sans text-[11px] font-medium dark:bg-background/10">
							{keys}
						</kbd>
					</TooltipContent>
				</Tooltip>
			))}
		</div>
	);
}

function subscribeToNothing() {
	return () => {};
}

function isMacPlatform() {
	return /Mac|iPhone|iPad/.test(navigator.userAgent);
}

// Whether a change only edits what's there, as typing does: the same trigger, and the same steps in the same places.
function isSameShape(before, after) {
	return (
		before.trigger.type === after.trigger.type &&
		before.steps.length === after.steps.length &&
		before.steps.every((step, index) => {
			const other = after.steps[index];
			return step.id === other.id && step.parentId === other.parentId && step.branch === other.branch;
		})
	);
}

// The trigger's card: what starts it, and who of them.
function describeTriggerNode(trigger, segmentName, confirms) {
	const tag = trigger.tag?.trim();
	const link = cleanLink(trigger.link);
	const title = {
		tagged: tag ? `Gets the tag “${tag}”` : TRIGGER_LABELS.tagged,
		clicked: link ? `Clicks a link to ${link}` : TRIGGER_LABELS.clicked,
		added: TRIGGER_LABELS.added,
	}[trigger.type] ?? TRIGGER_LABELS.joined;
	const detail = {
		tagged: "One contact at a time, by hand or API",
		clicked: link ? "In any of your issues" : "Any link in any of your issues",
		added: "From their page, or through the API",
	}[trigger.type] ?? (confirms ? "Once they confirm their address" : "As soon as they sign up");
	return { title, detail: segmentName ? `Only people in “${segmentName}”` : detail };
}

function toValues(automation) {
	const { trigger } = automation;
	return {
		name: automation.name === "Untitled automation" ? "" : automation.name,
		trigger: { type: trigger.type, tag: trigger.tag ?? "", link: trigger.link ?? "", segment: trigger.segment?.id ?? null },
		steps: fromStepTree(automation.steps).map(toValueStep),
	};
}

function toValueStep({ id, type, parentId, branch, amount, unit, subject, previewText, content, check, action }) {
	const place = { id, type, parentId: parentId ?? null, branch: branch ?? null };
	if (type === "wait") return { ...place, amount: amount ?? 1, unit: unit ?? "days" };
	if (type === "condition") return { ...place, check: { type: check?.type ?? null, tag: check?.tag ?? "", segment: check?.segment?.id ?? null } };
	if (type === "action") {
		return { ...place, action: { type: action?.type ?? null, tag: action?.tag ?? "", field: action?.field ?? "", value: String(action?.value ?? "") } };
	}
	return { ...place, subject: subject ?? "", previewText: previewText ?? "", content: content ?? "" };
}

function toInput({ name, trigger, steps }) {
	return {
		name,
		trigger: {
			type: trigger.type,
			...(trigger.type === "tagged" && trigger.tag?.trim() && { tag: trigger.tag.trim() }),
			...(trigger.type === "clicked" && trigger.link?.trim() && { link: trigger.link.trim() }),
			segment: trigger.segment ?? null,
		},
		steps: toStepTree(steps, toInputStep),
	};
}

function toInputStep({ id, type, amount, unit, subject, previewText, content, check, action }) {
	if (type === "wait") return { id, type, amount, unit };
	if (type === "email") return { id, type, subject, previewText, content };
	if (type === "action") return { id, type, ...(action?.type && { action: toInputAction(action) }) };
	if (!check?.type) return { id, type };
	return {
		id,
		type,
		check: {
			type: check.type,
			...(check.type === "tagged" && check.tag?.trim() && { tag: check.tag.trim() }),
			...(check.type === "segment" && check.segment && { segment: check.segment }),
		},
	};
}

function toInputAction({ type, tag, field, value }) {
	if (type !== "set_field") return { type, ...(tag?.trim() && { tag: tag.trim() }) };
	return { type, ...(field && { field, value }) };
}

// A step's ID, made here so the canvas and the server name it the same from the start: 24 hex digits, like a database ID.
function newStepId() {
	return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function newStep(type) {
	const place = { id: newStepId(), type, parentId: null, branch: null };
	if (type === "wait") return { ...place, amount: 1, unit: "days" };
	if (type === "condition") return { ...place, check: { type: "opened", tag: "", segment: null } };
	if (type === "action") return { ...place, action: { type: "add_tag", tag: "", field: "", value: "" } };
	return { ...place, subject: "", previewText: "", content: "" };
}

// The step and the steps in its branches, as a condition's are, by ID.
function collectSubtree(steps, id) {
	const ids = new Set([id]);
	for (let isGrowing = true; isGrowing; ) {
		isGrowing = false;
		for (const step of steps) {
			if (step.parentId && ids.has(step.parentId) && !ids.has(step.id)) {
				ids.add(step.id);
				isGrowing = true;
			}
		}
	}
	return ids;
}

function isSamePlace(one, other) {
	return Boolean(one && other) && one.parentId === other.parentId && one.branch === other.branch && one.index === other.index;
}

// Steps put at a place on the path: index in the list of its condition's branch, or of the automation's own steps.
function insertIntoList(steps, { parentId = null, branch = null, index }, items) {
	const list = listChildren(steps, parentId, branch);
	const placed = items.map((item) => ({ ...item, parentId, branch: parentId ? branch : null }));
	const anchor = list[index] ?? null;
	const at = anchor ? steps.indexOf(anchor) : list.length > 0 ? steps.indexOf(list.at(-1)) + 1 : steps.length;
	return [...steps.slice(0, at), ...placed, ...steps.slice(at)];
}

// A new email goes a day after the email it follows, and a day before the email or condition right after it: two emails
// never land at once, and a condition gives people time to read it. spacers: the two waits it may need, made beforehand so
// the update makes nothing new.
function withWaits(steps, place, step, [waitBefore, waitAfter]) {
	if (step.type !== "email") return insertIntoList(steps, place, [step]);
	const list = listChildren(steps, place.parentId, place.branch);
	const before = list[place.index - 1]?.type === "email" ? [waitBefore] : [];
	const after = ["email", "condition"].includes(list[place.index]?.type) ? [waitAfter] : [];
	return insertIntoList(steps, place, [...before, step, ...after]);
}

// A condition splits the path where it goes: the steps after it there move into its yes branch.
function withSplit(steps, place, condition) {
	const tail = new Set(listChildren(steps, place.parentId, place.branch).slice(place.index).map(({ id }) => id));
	const moved = steps.map((step) => (tail.has(step.id) ? { ...step, parentId: condition.id, branch: "yes" } : step));
	return insertIntoList(moved, place, [condition]);
}

// Whether a condition fits here: conditions nest MAX_CONDITION_DEPTH deep, the ones it would hold included.
function canSplitAt(steps, { parentId = null, branch = null, index }) {
	const list = listChildren(steps, parentId, branch);
	const held = index < list.length ? countConditionLevels(steps, parentId, branch) : 0;
	return getListDepth(steps, parentId) + 1 + held <= MAX_CONDITION_DEPTH;
}

// Where a click on the palette adds a step: right after the step selected, or at the end of the path, down each
// condition's yes branch.
function findClickPlace(steps, selectedId) {
	const selected = steps.find((step) => step.id === selectedId && step.type !== "condition");
	if (selected) return { parentId: selected.parentId, branch: selected.branch, index: listChildren(steps, selected.parentId, selected.branch).indexOf(selected) + 1 };
	let parentId = null;
	let branch = null;
	for (let depth = 0; depth <= MAX_CONDITION_DEPTH; depth += 1) {
		const list = listChildren(steps, parentId, branch);
		const last = list.at(-1);
		if (last?.type !== "condition") return { parentId, branch, index: list.length };
		parentId = last.id;
		branch = "yes";
	}
	return { parentId, branch, index: listChildren(steps, parentId, branch).length };
}

// The place nearest to where a step is dragged (a + on the path, or the slot it opened, which keeps it until another is
// clearly nearer), among those that take its type. null when there's none.
function findDropPlace(places, point, type, steps) {
	let best = null;
	let slot = null;
	for (const place of places) {
		if (type === "condition" && !place.isSlot && !canSplitAt(steps, place)) continue;
		const distance = Math.hypot(place.x - point.x, place.y - point.y);
		if (place.isSlot) slot = { ...place, distance };
		if (!best || distance < best.distance) best = { ...place, distance };
	}
	return slot && best && best.distance > slot.distance - SLOT_STICKINESS ? slot : best;
}

function getSelection(selectedId, values, known, problems) {
	if (!selectedId) return null;
	if (selectedId === "trigger") return { type: "trigger" };
	const step = values.steps.find((item) => item.id === selectedId);
	if (!step) return null;
	const problem = problems.find(({ stepId }) => stepId === step.id)?.message ?? null;
	const server = known.get(step.id);
	if (step.type === "wait") return { type: "wait", step, problem, anchor: getWaitAnchor(values.steps, step.id) };
	if (step.type === "condition") return { type: "condition", step, problem, branches: server?.branches ?? null, waiting: server?.waiting ?? 0 };
	if (step.type === "action") return { type: "action", step, problem, done: server?.done ?? 0, waiting: server?.waiting ?? 0 };
	return {
		type: "email",
		step,
		number: getEmailNumber(values.steps, step.id) ?? 1,
		stats: server?.stats ?? null,
		waiting: server?.waiting ?? 0,
		review: server?.review ?? null,
		problem,
	};
}

// The nodes down the path from the trigger at x = 0, each condition's branches side by side under it and an end under each
// path, the path between them, and the places a step can go (a + between two nodes, or the slot a drag opened), each with
// where it is. isDragging: something is dragged onto it, so the path's + buttons step aside.
function layoutFlow({ steps, trigger, known, problems, segmentNames, fields, isOn, finished, onRemove, onInsert, isDragging = false }) {
	const nodes = [];
	const edges = [];
	const places = [];
	const real = steps.filter(({ type }) => type !== "slot");
	const hasBranches = real.some(({ type }) => type === "condition");
	const byStep = new Map(problems.filter(({ stepId }) => stepId).map(({ stepId, message }) => [stepId, message]));
	const first = findNextStop(real);
	const sizeOf = (step) => NODE_SIZES[step.type === "slot" ? step.slotType : step.type];

	const widths = new Map();
	const widthOf = (parentId, branch) => {
		const key = `${parentId}:${branch}`;
		if (!widths.has(key)) {
			const list = listChildren(steps, parentId, branch);
			const last = list.at(-1);
			const split = last?.type === "condition" ? widthOf(last.id, "yes") + COLUMN_GAP + widthOf(last.id, "no") : 0;
			widths.set(key, Math.max(NODE_SIZES.end.width, split, ...list.map((step) => sizeOf(step).width)));
		}
		return widths.get(key);
	};

	const add = (id, type, data, x, y, size) => {
		nodes.push({
			id,
			type,
			position: { x: x - size.width / 2, y },
			data,
			width: size.width,
			height: size.height,
			measured: { width: size.width, height: size.height },
			draggable: MOVABLE_TYPES.includes(type),
			selectable: type !== "end" && type !== "slot",
			deletable: false,
		});
	};

	// The path from one node to the next, and the place between them: index, the steps before it in its list.
	const connect = (from, to, place, branchLabel) => {
		const types = ["email", "wait", ...(canSplitAt(real, place) ? ["condition"] : []), "action"];
		edges.push({
			id: `${from.id}-${to.id}`,
			source: from.id,
			target: to.id,
			type: "insert",
			animated: isOn,
			data: { isQuiet: isDragging, label: "Add a step here", branchLabel, types, onInsert: (type) => onInsert(place, type) },
		});
		places.push({ ...place, x: to.x, y: branchLabel ? to.y - BRANCH_PLUS_OFFSET : (from.bottom + to.y) / 2, isSlot: false });
	};

	const dataOf = (step) => {
		const stored = known.get(step.id);
		const problem = byStep.get(step.id) ?? null;
		const remove = () => onRemove(step.id);
		if (step.type === "wait") return { label: describeWait(step), problem, onRemove: remove };
		if (step.type === "condition") {
			const segmentName = step.check?.segment ? (segmentNames.get(step.check.segment) ?? null) : null;
			return { description: describeCheck(step.check, segmentName), branches: stored?.branches ?? null, waiting: stored?.waiting ?? 0, problem, onRemove: remove };
		}
		if (step.type === "action") {
			const description = describeAction(step.action, fields.get(step.action?.field) ?? null);
			return { type: step.action?.type, description, done: stored?.done ?? 0, waiting: stored?.waiting ?? 0, problem, onRemove: remove };
		}
		return {
			step,
			number: getEmailNumber(real, step.id) ?? 1,
			timing: first?.step.id === step.id && first.waitMs === 0 ? "right away" : null,
			stats: stored?.stats ?? null,
			waiting: stored?.waiting ?? 0,
			review: stored?.review ?? null,
			problem,
			onRemove: remove,
		};
	};

	const layoutList = (parentId, branch, x, y, from, branchLabel) => {
		let previous = from;
		let top = y;
		let index = 0;
		let label = branchLabel;
		for (const step of listChildren(steps, parentId, branch)) {
			const size = sizeOf(step);
			const id = step.type === "slot" ? SLOT_ID : step.id;
			const place = { parentId, branch, index };
			add(id, step.type, step.type === "slot" ? { type: step.slotType } : dataOf(step), x, top, size);
			if (step.type === "slot") places.push({ ...place, x, y: top + size.height / 2, isSlot: true });
			connect(previous, { id, x, y: top }, place, label);
			label = null;
			previous = { id, bottom: top + size.height };
			top += size.height + GAP;
			if (step.type !== "slot") index += 1;
			if (step.type === "condition") {
				const yes = widthOf(step.id, "yes");
				const no = widthOf(step.id, "no");
				const left = x - (yes + COLUMN_GAP + no) / 2;
				layoutList(step.id, "yes", left + yes / 2, top + BRANCH_DROP, previous, "Yes");
				layoutList(step.id, "no", left + yes + COLUMN_GAP + no / 2, top + BRANCH_DROP, previous, "No");
				return;
			}
		}
		const id = `end:${parentId ?? "root"}:${branch ?? ""}`;
		add(id, "end", { finished: hasBranches ? 0 : finished }, x, top, NODE_SIZES.end);
		connect(previous, { id, x, y: top }, { parentId, branch, index }, label);
	};

	add("trigger", "trigger", trigger, 0, 0, NODE_SIZES.trigger);
	layoutList(null, null, 0, NODE_SIZES.trigger.height + GAP, { id: "trigger", bottom: NODE_SIZES.trigger.height }, null);
	return { nodes, edges, places };
}
