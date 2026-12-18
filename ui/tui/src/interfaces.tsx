// Interfaces: the form, and in each interface's open row netifd's live
// state (polled) and starting, restarting or stopping it at once, asked
// first with core's warning (interfaceActionQuestion: strong when it's
// the interface sewr reaches the router through, or the internet's). The
// protocols are sewr's and packages' (core's interfacesFormHook: checked
// again with each load); one left out is said above the form. A package
// protocol's row also has its status (core's protoStatusView, polled with
// the rest), its child list's rows (the form's nested section) and its
// buttons (action-panel.tsx).

import {
	ACTION_VERBS, ActionPanels, CHILDREN, DHCP_SETTINGS, dhcpServerQuery, IFACES, SET_UP_DHCP_SERVER, INTERFACE_STATES_POLL_MS, type InterfaceAction, InterfaceActions,
	interfaceActionQuestion, interfaceOf, interfaceStatus, interfacesNote, liveStateUnavailable, loadInterfacesLive, noteText, protoChoices, protoStatusView,
	refreshKeys, statusCalls, uciText as text, ubusAccess, interfacesFormHook, type InterfacesForm, INTERFACES_LIST, ZONE_SET, ZoneAssign, zoneField, zoneOf, zoneOffered,
} from '@sewr/core';
import { statusLines, useRowButtons } from './action-panel.tsx';
import { Text } from './ink-text.tsx';
import { useContext, useEffect, useRef, useState } from 'react';
import { type FormPage, type RowAction, SettingsFormView, useFormReload } from './form.tsx';
import { base, Live, useAccess, useController, usePoll, useStore } from './hooks.ts';
import { useExtras } from './extras.tsx';
import { askAbout, useKeys, usePageInput } from './keys.ts';
import { toneColor, type ViewProps } from './parts.tsx';
import { G, SEP } from './glyphs.ts';

const ACTIONS = [ubusAccess('network.interface', 'up'), ubusAccess('network.interface', 'down')];

const useInterfacesForm = interfacesFormHook(base);

// the page: its form (its protocols the extensions' too) and what it adds
export function InterfacesView(props: ViewProps) {
	const reachable = useContext(Live);
	const settings = useInterfacesForm({ ...props, quiet: { reachable } });
	useFormReload(settings);
	const page = useInterfacesPage(props, settings);
	return <SettingsFormView target={props.query} settings={settings} writable={props.writable} width={props.width} height={props.height} page={page} />;
}

export function useInterfacesPage(props: ViewProps, { form, notes, protocols, slotList, sources }: InterfacesForm): FormPage {
	const { ubus, onExpired, host, client, allowed, open, width, height } = props;
	// (nothing staged from a cached copy of the form: its own read first)
	const writable = props.writable && !form.state.stale;
	const current = useRef(protocols);
	current.current = protocols;
	// the protocols' status with the rest, where a row has one
	const status = usePoll(() => ({ load: () => loadInterfacesLive(ubus, () => statusCalls(form, current.current)) }), [ubus], onExpired, INTERFACE_STATES_POLL_MS);
	// offered only once rpcd says so (no answer, the session's end too: not offered)
	const canAct = useAccess(ubus, ACTIONS, () => {}).may(...ACTIONS);
	const actions = useController(() => new InterfaceActions(ubus), [ubus]);
	const { busy, results } = useStore(actions);
	// the firewall zone each interface's row has chosen, until Set zone stages it
	const zones = useController(() => new ZoneAssign(ubus, props.changes, props.snapshots), [ubus]);
	const zoneState = useStore(zones);
	const [chosen, setChosen] = useState<Record<string, string>>({});
	const zoned = zoneOffered(form.context, writable, allowed('/firewall', 'write'));
	const { ask } = useKeys();
	usePageInput(input => {
		if (input === 'r') extras.reload();
	});
	// a row switched to a protocol with a status: its state at once
	const asked = statusCalls(form, protocols).map(c => c.proto).join(' ');
	useEffect(() => {
		if (asked) status.refresh();
	}, [asked]);
	const live = status.data?.states;
	const states = live?.status === 'ok' ? live.data : undefined;
	const via = states && interfaceOf(states, host);
	const panels = useController(() => new ActionPanels(ubus, host, onExpired), [ubus]);
	useEffect(() => panels.prune(), [form.state]);
	panels.after = a => {
		void sources?.load(refreshKeys(a));
		status.refresh();
	};
	const extras = useExtras(props, INTERFACES_LIST, form.state.sections[IFACES]?.rows.flatMap(r => (r.name !== undefined ? [{ interface: r.name }] : [])), { own: slotList, done: status.refresh });
	const buttons = useRowButtons(form, protocols, panels, writable, protoChoices(form.context, protocols).map(([p]) => p), ask, { width, height });

	return {
		before: [live?.status === 'unavailable' && { text: liveStateUnavailable(live.reason), dim: true }, ...notes.map(text => ({ text, dim: true })), ...extras.said()],
		row: (i, r) => {
			const name = r.name;
			// a protocol's buttons on the row (an import, a peer's export)
			const more = i === IFACES || i === CHILDREN ? buttons(i, r) : undefined;
			if (i !== IFACES || name === undefined) return more;
			const state = states?.find(s => s.name === name);
			const s = interfaceStatus(name, state, !!states, client, form.context, via);
			const proto = protocols.find(p => p.proto === text(r.values.proto));
			const own = protoStatusView(proto, name, proto && status.data?.status[proto.proto]);
			const result = results[name];
			const zoneNow = zoneOf(form.context, name);
			const zone = chosen[name] ?? zoneNow;
			const zoneResult = zoneState.results[name];
			const added = extras.parts({ interface: name });
			const cells = extras.cells({ interface: name });
			const act = (a: InterfaceAction): RowAction => ({
				label: ACTION_VERBS[a],
				disabled: busy.includes(name),
				run: () => {
					const q = interfaceActionQuestion(name, a, { state, ctx: form.context, via, host, client });
					actions.clear(name);
					// after it, a fresh look at once
					askAbout(ask, q, () => void actions.run(name, a).then(status.refresh));
				},
			});
			return {
				badge: s.dot && <Text color={toneColor(s.dot.tone)}>{G.on}</Text>,
				lines: [
					s.quiet ? <Text dimColor wrap="truncate">{s.state}</Text> : (
						<Text wrap="truncate">
							<Text bold>{s.state}</Text>
							{s.uptime && <Text dimColor> {s.uptime}</Text>}
							{s.stopped && <Text dimColor> {s.stopped}</Text>}
							{s.errors && <Text color="red">{SEP}{s.errors}</Text>}
							{s.addresses.length > 0 && `${SEP}${s.addresses.join(', ')}`}
							{s.mine && <Text dimColor>{SEP}{s.mine}</Text>}
						</Text>
					),
					s.ipv6.length > 0 && <Text dimColor wrap="truncate">{s.ipv6.map(x => `${x.label}: ${x.value}`).join(SEP)}</Text>,
					<Text dimColor wrap="truncate">{s.facts}</Text>,
					...(own ? statusLines(own) : []),
					result && <Text color={result.error ? 'red' : undefined} dimColor={!result.error} wrap="truncate">{result.text}</Text>,
					zoned && zoneResult && <Text color={zoneResult.error ? 'red' : undefined} dimColor={!zoneResult.error} wrap="truncate">{zoneResult.text}</Text>,
					...extras.columns.map(c => <Text dimColor wrap="truncate">{c.header}: {cells[c.key]}</Text>),
					...(more?.lines ?? []),
					...(added.lines ?? []),
				].filter(l => !!l),
				actions: [
					...(canAct ? s.actions.map(act) : []),
					...(s.dhcp && allowed('/dhcp', 'read') ? [{ label: DHCP_SETTINGS(), run: () => open('/dhcp', dhcpServerQuery(name)) }] : []),
					...(!s.dhcp && name !== 'loopback' && allowed('/dhcp', 'write') ? [{ label: SET_UP_DHCP_SERVER(), run: () => open('/dhcp', dhcpServerQuery(name)) }] : []),
					...(zoned ? [{
						label: ZONE_SET(), disabled: !!zoneState.busy || zone === zoneNow,
						run: () => void zones.assign(name, zone).then(() => setChosen(({ [name]: _, ...rest }) => rest)),
					}] : []),
					...(more?.actions ?? []),
					...(added.actions ?? []),
				],
				fields: [
					...(zoned ? [{ field: zoneField(form.context, name), value: zone, set: (v: string | string[]) => setChosen(c => ({ ...c, [name]: String(v) })), readOnly: false }] : []),
					...more?.fields ?? [], ...added.fields ?? [],
				],
			};
		},
		tail: [{ key: 'luci', note: { text: noteText(interfacesNote(path => allowed(path, 'read'))), dim: true } }],
	};
}
