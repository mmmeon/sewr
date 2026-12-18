// Interfaces: the logical interfaces with their protocol, and the bridges.
// Each interface shows netifd's live state next to its settings, and can be
// restarted or stopped at once (not staged, nothing rolls it back): asked
// first, and warned about when it's the interface this page reaches the
// router through (core's interfaceStatus, interfaceActionQuestion and
// InterfaceActions, as the terminal has them). The protocols are sewr's
// and packages' (core's interfacesFormHook: checked again with each load);
// one left out is said above the form. A package protocol's row also has
// its status (core's protoStatusView, polled with the rest), its child
// list's rows in it (the form's nested section) and its buttons
// (action-panel.tsx).

import {
	ACTION_VERBS, ActionPanels, CHILDREN, type Client, DHCP_SETTINGS, dhcpServerQuery, IFACES, SET_UP_DHCP_SERVER, INTERFACE_STATES_POLL_MS, type InterfaceAction, InterfaceActions,
	interfaceActionQuestion, interfaceOf, type InterfacesContext, type InterfacesLive, type InterfaceState, type InterfaceStatus as Status, interfaceStatus,
	interfacesNote, interfacesFormHook, liveStateUnavailable, loadInterfacesLive, type Loader, protoChoices, protoStatusView, rowButtons, type RowView, statusCalls,
	refreshKeys, uciText as text, ubusAccess, INTERFACES_LIST, ZONE_SET, ZoneAssign, zoneField, zoneOf, zoneOffered,
} from '@sewr/core';
import { ProtoStatusView, RowButtons } from './action-panel.tsx';
import { Fragment } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import { ConfirmBox, useConfirm } from '../confirm.tsx';
import type { ScreenProps } from '../pages.ts';
import { Dot } from '../parts.tsx';
import { Note, SettingsFormView } from '../settings.tsx';
import { base, documentVisibility, Reachable, useController, usePoll, useStore } from '../hooks.ts';
import { ExtrasInline, ExtrasNotes, useExtras } from '../extras.tsx';
import { useAccess, useNotesOnConsole } from '../screen-hooks.ts';

const ACTIONS = [ubusAccess('network.interface', 'up'), ubusAccess('network.interface', 'down')];

const useInterfacesForm = interfacesFormHook(base);

// the DHCP page with an interface's server open
const dhcpServerLink = (iface: string) => `#/dhcp?${new URLSearchParams(dhcpServerQuery(iface))}`;

export default function InterfacesScreen(props: ScreenProps) {
	const reachable = useContext(Reachable);
	const settings = useInterfacesForm({ ...props, quiet: { visibility: documentVisibility, reachable } });
	const { form, protocols, sources } = settings;
	const current = useRef(protocols);
	current.current = protocols;
	// the protocols' status with the rest, where a row has one
	const status = usePoll((): Loader<InterfacesLive> => ({ load: () => loadInterfacesLive(props.ubus, () => statusCalls(form, current.current)) }),
		[props.ubus], props.onExpired, INTERFACE_STATES_POLL_MS);
	// restarting interfaces: offered only once rpcd says so (an answer that
	// doesn't come, the session's end too, offers nothing)
	const canAct = useAccess(props.ubus, ACTIONS, () => {}).may(...ACTIONS);
	const actions = useController(() => new InterfaceActions(props.ubus), [props.ubus]);
	const zones = useController(() => new ZoneAssign(props.ubus, props.changes, props.snapshots), [props.ubus]);
	// (nothing staged from a cached copy of the form: its own read first)
	const writable = props.writable && !settings.view.stale;
	const zoned = zoneOffered(form.context, writable, props.allowed('/firewall', 'write'));
	const host = location.hostname;
	const panels = useController(() => new ActionPanels(props.ubus, host, props.onExpired), [props.ubus]);
	useEffect(() => panels.prune(), [settings.view]);
	panels.after = a => {
		void sources?.load(refreshKeys(a));
		status.refresh();
	};
	const extras = useExtras(props, INTERFACES_LIST, form.state.sections[IFACES]?.rows.flatMap(r => (r.name !== undefined ? [{ interface: r.name }] : [])), { own: settings.slotList, done: status.refresh });

	useNotesOnConsole(settings.notes);
	// a row switched to a protocol with a status: its state at once
	const asked = statusCalls(form, protocols).map(c => c.proto).join(' ');
	useEffect(() => {
		if (asked) status.refresh();
	}, [asked]);
	const live = status.data?.states;
	const states = live?.status === 'ok' ? live.data : undefined;
	const via = states && interfaceOf(states, host);
	const offered = protoChoices(form.context, protocols).map(([p]) => p);
	const parts = (i: number, r: RowView, index: number) => {
		// a protocol's buttons on the row (an import, a peer's export)
		const buttons = rowButtons(form, protocols, i, index, writable, offered);
		const more = buttons.length > 0 && <RowButtons key={r.key} buttons={buttons} panels={panels} press={b => panels.press(form, protocols, i, b)} />;
		if (i === CHILDREN) return more ? { extra: more } : undefined;
		if (i !== IFACES) return undefined;
		if (r.name === undefined) return more ? { extra: more } : undefined;
		const state = states?.find(s => s.name === r.name);
		const s = interfaceStatus(r.name, state, !!states, props.client, form.context, via);
		const proto = protocols.find(p => p.proto === text(r.values.proto));
		const own = protoStatusView(proto, r.name, proto && status.data?.status[proto.proto]);
		return {
			badge: s.dot && <Dot tone={s.dot.tone} label={s.dot.label} />,
			// after an action, a fresh look at once
			extra: <>
				<InterfaceState name={r.name} s={s} state={state} context={form.context} client={props.client} may={props.allowed}
					via={via} host={host} canAct={canAct} actions={actions} onDone={status.refresh} />
				{zoned && <ZoneSetter name={r.name} context={form.context} zones={zones} />}
				{own && <ProtoStatusView view={own} />}
				{more}
				<ExtrasInline extras={extras} row={{ interface: r.name }} />
			</>,
		};
	};
	const note = interfacesNote(path => props.allowed(path, 'read'));

	return (
		<main class="page">
			{live?.status === 'unavailable' && <p class="muted" role="status">{liveStateUnavailable(live.reason)}</p>}
			{settings.notes.map(n => <p key={n} class="muted small">{n}</p>)}
			<SettingsFormView settings={settings} writable={props.writable} elsewhere={props.editingElsewhere} deciding={!props.lockKnown} parts={parts} />
			<ExtrasNotes extras={extras} />
			{note.some(Boolean) && <p class="muted small"><Note parts={note} /></p>}
		</main>
	);
}

// an interface's live state (s, core's words for it) and its actions
function InterfaceState({ name, s, state, context, client, may, via, host, canAct, actions, onDone }: {
	name: string; s: Status; state?: InterfaceState; context?: InterfacesContext; client: Client; may: ScreenProps['allowed'];
	via?: string; host: string; canAct: boolean; actions: InterfaceActions; onDone: () => void;
}) {
	const confirm = useConfirm<InterfaceAction>();
	const asking = confirm.asking;
	const { busy: running, results } = useStore(actions);
	const busy = running.includes(name);
	const result = results[name];

	const ask = (a: InterfaceAction) => (e: MouseEvent) => {
		confirm.show(a, e);
		actions.clear(name);
	};
	const run = (e: MouseEvent) => {
		if (!asking) return;
		const action = asking;
		if (!confirm.accept(e)) return;
		void actions.run(name, action).then(onDone);
	};
	const q = asking && interfaceActionQuestion(name, asking, { state, ctx: context, via, host, client });

	return (
		<div class="iface-state">
			<p>
				{s.quiet ? <span class="muted">{s.state}</span>
					: <>
						<strong>{s.state}</strong>
						{s.uptime && <span class="muted"> {s.uptime}</span>}
						{s.stopped && <span class="muted"> {s.stopped}</span>}
						{s.errors && <span class="error" data-state="bad"> · {s.errors}</span>}
						{s.addresses.length > 0 && <> · <span class="addr">{s.addresses.join(', ')}</span></>}
						{s.mine && <span class="muted"> · {s.mine}</span>}
					</>}
			</p>
			{s.ipv6.length > 0 && <p class="muted small">
				{s.ipv6.map((x, i) => <Fragment key={x.label}>{i > 0 && ' · '}{x.label}: <span class="addr">{x.value}</span></Fragment>)}
			</p>}
			<p class="muted small">
				{s.facts}
				{s.dhcp && may('/dhcp', 'read') && <> (<a href={dhcpServerLink(name)}>{DHCP_SETTINGS()}</a>)</>}
				{!s.dhcp && name !== 'loopback' && may('/dhcp', 'write') && <> (<a href={dhcpServerLink(name)}>{SET_UP_DHCP_SERVER()}</a>)</>}
			</p>
			{canAct && s.actions.length > 0 && <div class="actions">
				{s.actions.map(a => (
					<button key={a} type="button" class="secondary" disabled={busy} aria-expanded={asking === a} onClick={ask(a)}>{ACTION_VERBS[a]}</button>
				))}
			</div>}
			{result && <p class={result.error ? 'error' : 'muted'} data-state={result.error ? 'bad' : undefined} role="status">{result.text}</p>}
			{q && <ConfirmBox label={q.label} strong={q.strong} danger={q.strong} hint={confirm.hint} cancelRef={confirm.cancelRef}
				onCancel={confirm.cancel} onConfirm={run} confirm={q.label}>
				<p><strong>{q.ask}</strong> {q.detail}</p>
			</ConfirmBox>}
		</div>
	);
}

// the interface's firewall zone: chosen, then staged by Set zone (core's ZoneAssign)
function ZoneSetter({ name, context, zones }: { name: string; context?: InterfacesContext; zones: ZoneAssign }) {
	const now = zoneOf(context, name);
	const [chosen, setChosen] = useState(now);
	useEffect(() => setChosen(now), [now]);
	const { busy, results } = useStore(zones);
	const f = zoneField(context, name);
	const id = `zone-${name}`;
	const result = results[name];
	return (
		<div class="field">
			<label for={id}>{f.label}</label>
			<div class="with-action">
				<select id={id} value={chosen} onChange={e => setChosen((e.target as HTMLSelectElement).value)}>
					{(f.choices ?? []).map(([c, label]) => <option key={c} value={c}>{label}</option>)}
				</select>
				<button type="button" class="secondary" disabled={!!busy || chosen === now} onClick={() => void zones.assign(name, chosen)}>{ZONE_SET()}</button>
			</div>
			<p class="muted small">{f.help}</p>
			{result && <p class={result.error ? 'error' : 'muted'} data-state={result.error ? 'bad' : undefined} role="status">{result.text}</p>}
		</div>
	);
}
