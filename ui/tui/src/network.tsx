// The Network settings pages beyond their forms, laid out from core's
// views of them as the web's screens have them: Wireless's form and notes, the
// routes netifd has set up below Routes' form, Firewall's tabs and a
// zone's forwardings, and DHCP's tabs, its leases' with the active DHCPv4
// and DHCPv6 leases (Enter makes one a static lease). DNS is only its
// form (pages.ts).

import {
	ACTIVE_LEASES_TITLE, ACTIVE_LEASES6_TITLE, DHCP, DHCP_LEFT_TO_LUCI, DHCP_SERVER_PARAM, DHCP_TABS, type DhcpContext, type DhcpTab, dhcpTabOf, dhcpTabSections, errorText, FIREWALL, FIREWALL_LEFT_TO_LUCI, FIREWALL_TABS, type FirewallContext,
	errorsElsewhere, firewallFileAccess, firewallSettings, type FirewallTab, firewallTabOf, firewallTabSections, tabBlocked, tabInfos, INCLUDE_CLOSE_QUESTION, INCLUDE_MAX, INCLUDE_RISK, INCLUDE_WORDS, IncludeEditor, includeFollowHook, includeIntro, LOADING, hasLeaseIds, hostRowFor, hostRowForLease6, type Lease, type Lease6, lease6Columns, lease6Rows, leaseColumns, leaseIdColumns, leaseKeys, leaseRows,
	LEASES_LIST, LEASES_POLL_MS, LIVE_ROUTES_NOTE, LIVE_ROUTES_POLL_MS, LIVE_ROUTES_TITLE, liveRouteColumns, liveRouteRows, loadDhcpLeases, loadLiveRoutes, makeStatic, makeStatic6, mapSection,
	NO_LEASES, NO_LEASES6, NONE_LISTED, noteText, routeKeys, ROUTES_FOOT_NOTE, ROUTES_LIST, serverRowKey, type SettingsForm, setUpServer, STATIC_LEASE, staticLease6Action, staticLeaseAction, uciList,
	WIRELESS_CLIENTS_NOTE, wirelessFormHook, wirelessNotes, zoneForwardings, zoneForwardsText,
} from '@sewr/core';
import { Text } from './ink-text.tsx';
import { useContext, useEffect, useRef, useState } from 'react';
import { type FormLine, type FormPage, SettingsFormView, useFormReload } from './form.tsx';
import { rowEntries, useExtras, withCells } from './extras.tsx';
import { base, Live, useAccess, useController, useFormReports, usePoll, useSettingsForm, useStore } from './hooks.ts';
import { keyHint, useKeys, usePageInput, useTakeBack } from './keys.ts';
import { FROM_LOCAL_FILE, fromLocalFileHelp, panelFile } from './files.ts';
import { SEP } from './glyphs.ts';
import { fileLines, fileText } from './items.tsx';
import type { ViewProps } from './parts.tsx';
import { TAB_KEYS, usePageTabs } from './tabs.tsx';
import { tableTail } from './table.tsx';
import { t } from '@sewr/core';

// what's left to LuCI, at the end
const luci = (text: string) => ({ key: 'luci', note: { text, dim: true } });

// --- Wireless: why there's nothing to set up, choices not the hardware's;
// its form's parts sewr's and packages' (core's wirelessFormHook)

const useWirelessForm = wirelessFormHook(base);

export function WirelessView(props: ViewProps) {
	const reachable = useContext(Live);
	const settings = useWirelessForm({ ...props, quiet: { reachable } });
	useFormReload(settings);
	const { view, form, notes } = settings;
	const page: FormPage = {
		before: [
			...wirelessNotes(view, form.context).map(n => ({ text: n.text, color: n.notice ? 'yellow' : undefined, dim: !n.notice })),
			...notes.map(text => ({ text, dim: true })),
		],
		tail: [{ key: 'clients', note: { text: noteText(WIRELESS_CLIENTS_NOTE), dim: true } }],
	};
	return <SettingsFormView target={props.query} settings={settings} writable={props.writable} width={props.width} height={props.height} page={page} />;
}

// --- Routes: what netifd has set up now, below the static ones

export function useRoutesPage(props: ViewProps): FormPage {
	const { ubus, onExpired } = props;
	const live = usePoll(() => ({ load: () => loadLiveRoutes(ubus) }), [ubus], onExpired, LIVE_ROUTES_POLL_MS);
	const extras = useExtras(props, ROUTES_LIST, live.data?.status === 'ok' ? liveRouteRows(live.data.data).map(routeKeys) : undefined);
	usePageInput(input => {
		if (input === 'r') extras.reload();
	});
	return {
		tail: [
			...(live.data ? [
				{ key: 'live', heading: LIVE_ROUTES_TITLE() },
				...(live.data.status === 'ok' ? [{ key: 'live-note', note: { text: LIVE_ROUTES_NOTE(), dim: true } }] : []),
				...tableTail('live', mapSection(live.data, l => withCells(extras, liveRouteRows(l), routeKeys)), [...liveRouteColumns, ...extras.columns], NONE_LISTED()),
				...extras.said().map((s, i) => ({ key: `live-said${i}`, note: s })),
			] : []),
			luci(ROUTES_FOOT_NOTE()),
		],
	};
}

// --- Firewall: tabs of one form (t and T go through them), a zone's
// forwardings, and a custom rule's file edited after the rules (core's
// IncludeEditor, as on the web: its lines as a list, read in from a local
// file too; checked by fw4 on the router; staged into the row only as asked)

const FILE_CHECKS = Object.values(firewallFileAccess);
const useIncludeFollow = includeFollowHook(base);

export function FirewallView(props: ViewProps) {
	// the form and the file editor: the shell hears one "editing"
	const reports = useFormReports(props);
	const settings = useSettingsForm(firewallSettings, { ...props, ...reports.part('form') });
	useFormReload(settings);
	const page = useFirewallPage(props, settings, reports.part('include').onEditing);
	return <SettingsFormView target={props.query} settings={settings} writable={props.writable} width={props.width} height={props.height} page={page} />;
}

function useFirewallPage(props: ViewProps, { form, view, settling }: SettingsForm<FirewallContext>, onEditing: (editing: boolean) => void): FormPage {
	const { tab: shown, line } = usePageTabs(props, tabInfos(FIREWALL_TABS, firewallTabOf, id => tabBlocked(view, firewallTabSections, id)));
	const tab = shown as FirewallTab;
	const elsewhere = errorsElsewhere(view, FIREWALL_TABS, firewallTabSections, tab);
	const { may } = useAccess(props.ubus, FILE_CHECKS, props.onExpired);
	const { ask } = useKeys();
	const editor = useController(() => new IncludeEditor(props.ubus), [props.ubus], { expired: props.onExpired });
	const es = useStore(editor);
	const editing = editor.editing();
	useEffect(() => onEditing(editing), [editing]);
	const at = view.loaded ? editor.row(form) : undefined;
	useIncludeFollow(editor, form, view);
	const [focus, setFocus] = useState<FormPage['focus']>();
	const [from, setFrom] = useState('');
	const [fromSaid, setFromSaid] = useState<string>();
	// what's asked (staging, closing), taken back once it no longer holds
	const askIt = useTakeBack(ask, key => (key.startsWith('stage:') ? key === `stage:${editor.question(form)?.asked}` : key === `close:${editor.state.key}` && editor.editing()));
	const editable = props.writable && view.loaded && !settling && !view.saving && may(firewallFileAccess.writeInclude);
	const canCheck = editable && may(firewallFileAccess.checkInclude);

	const open = (key: string) => {
		setFrom('');
		setFromSaid(undefined);
		void editor.open(form, key).then(() => setFocus({ key: 'inc-text' }));
	};
	const closed = (key: string) => {
		editor.close();
		setFocus({ section: FIREWALL.includes, row: key });
	};
	const close = () => {
		const key = editor.state.key;
		if (!key) return;
		if (!editor.editing()) return closed(key);
		askIt(`close:${key}`, INCLUDE_CLOSE_QUESTION(), () => closed(key));
	};
	const stage = () => {
		const q = editor.question(form);
		if (q) askIt(`stage:${q.asked}`, q, () => void editor.stage(form, q.asked));
	};
	const read = async () => {
		try {
			editor.edit(await panelFile(from));
			setFromSaid(undefined);
		} catch (e) {
			setFromSaid(errorText(e));
		}
	};

	const editorLines = (): FormLine[] => {
		// (no row: it's gone, the text kept: said below)
		const r = at?.row;
		if (tab !== 'custom' || !es.key || !view.loaded) return [];
		const out: FormLine[] = [
			{ key: 'inc-h', heading: `${INCLUDE_WORDS.title}${SEP}${es.path || INCLUDE_WORDS.newFile}` },
			...(r ? [{ key: 'inc-intro', note: { text: includeIntro(r), dim: true } }] : []),
			{ key: 'inc-risk', note: { text: INCLUDE_RISK(), color: 'yellow' } },
		];
		if (es.loadError) return [...out, { key: 'inc-error', note: { text: es.loadError, color: 'red' } }, { key: 'inc-close', action: { label: INCLUDE_WORDS.close, run: close } }];
		if (!es.file || es.busy === 'load') return [...out, { key: 'inc-loading', note: { text: LOADING(), dim: true } }];
		const note = editor.fileNote();
		if (note) out.push({ key: 'inc-note', note: { text: note.text, color: note.bad ? 'yellow' : undefined, dim: !note.bad } });
		const error = editor.error();
		out.push({
			key: 'inc-text', field: {
				field: { option: 'include_text', label: INCLUDE_WORDS.lines, type: 'list', raw: true },
				value: fileLines(es.text), readOnly: !editable, busy: es.busy === 'stage', error,
				set: l => editor.edit(fileText(Array.isArray(l) ? l : fileLines(String(l)))),
			},
		});
		if (editable) out.push(
			{
				key: 'inc-from', field: {
					field: { option: 'include_from', label: FROM_LOCAL_FILE(), type: 'text', raw: true, help: fromLocalFileHelp(INCLUDE_MAX / 1024) },
					value: from, set: v => setFrom(String(v ?? '')), submit: x => (x.trim() ? void read() : undefined), busy: !!es.busy, error: fromSaid,
				},
			},
		);
		const c = editor.checkView(form);
		if (!canCheck && c.state !== 'script') out.push({ key: 'inc-check', note: { text: INCLUDE_WORDS.noCheck, dim: true } });
		else out.push({ key: 'inc-check', note: { text: c.text, color: c.state === 'failed' || c.state === 'error' ? 'red' : c.state === 'passed' ? 'green' : undefined, dim: !['failed', 'error', 'passed'].includes(c.state) } });
		c.lines.forEach((l, n) => out.push({ key: `inc-l${n}`, note: { text: l.line ? t('sewr.core.common.line_error', 'Line {line}: {error}', { line: l.line, error: l.text }) : l.text, color: 'red' } }));
		c.warnings.forEach((w, n) => out.push({ key: `inc-w${n}`, note: { text: w, color: 'yellow' } }));
		const differs = editor.rowGone(form) ?? editor.pathDiffers(form);
		if (differs || editing) out.push({ key: 'inc-unsaved', note: { text: differs ?? INCLUDE_WORDS.unsaved, color: 'yellow' } });
		const busy = !!es.busy;
		if (canCheck && c.state !== 'script') out.push({ key: 'inc-do-check', action: { label: es.busy === 'check' ? INCLUDE_WORDS.checkingLabel : INCLUDE_WORDS.check, disabled: busy || !!error, run: () => void editor.check(form) } });
		if (editable) out.push(
			{ key: 'inc-stage', action: { label: es.busy === 'stage' ? INCLUDE_WORDS.staging : INCLUDE_WORDS.stageAsk, disabled: busy || !editing || !editor.question(form), run: stage } },
			{ key: 'inc-undo', action: { label: INCLUDE_WORDS.undo, disabled: busy || !editing, run: editor.undo } },
		);
		out.push({ key: 'inc-close', action: { label: INCLUDE_WORDS.close, disabled: es.busy === 'stage', run: close } });
		if (es.result) out.push({ key: 'inc-result', note: { text: es.result.text, color: es.result.ok ? undefined : 'red', dim: es.result.ok } });
		return out;
	};

	return {
		before: [
			line,
			elsewhere && { text: elsewhere, color: 'red' },
		],
		only: [...FIREWALL_TABS.find(tv => tv.id === tab)!.sections],
		row: (i, r) => {
			if (i === FIREWALL.includes) {
				if (!may(firewallFileAccess.include) || r.removed) return undefined;
				const on = es.key === r.key;
				return {
					actions: on ? [] : [{ label: INCLUDE_WORDS.edit, disabled: !view.loaded || !!view.stale || editing || !!es.busy, run: () => open(r.key) }],
				};
			}
			if (i !== FIREWALL.zones) return undefined;
			const f = zoneForwardings(form, r);
			return {
				after: zoneForwardsText(form, r),
				lines: [
					f.note && <Text dimColor wrap="truncate">{f.note}</Text>,
					...f.errors.map(e => <Text color="red" wrap="truncate">{e}</Text>),
				].filter(l => !!l),
				fields: f.groups.map(g => ({
					field: { option: `~${g.dir}`, label: g.label, type: 'list' as const, choices: g.zones.map(z => [z, z] as [string, string]), help: g.help },
					value: g.on,
					set: v => g.set(uciList(v)),
				})),
			};
		},
		tail: [...editorLines(), luci(FIREWALL_LEFT_TO_LUCI())],
		focus,
		keys: TAB_KEYS(),
	};
}

// --- DHCP: tabs of one form (t and T go through them, as on the web);
// on the leases' tab the active leases above the static ones, Enter on one
// making it a static lease (or going to the one it has); opened from
// Interfaces, an interface's server (one set up where it has none, once
// this terminal can edit)

export function useDhcpPage(props: ViewProps, { form, view, settling, goTo }: SettingsForm<DhcpContext>): FormPage {
	const { ubus, onExpired, writable, query } = props;
	const { tab: shown, line, choose } = usePageTabs(props, tabInfos(DHCP_TABS, dhcpTabOf, id => tabBlocked(view, dhcpTabSections, id)));
	const tab = shown as DhcpTab;
	const elsewhere = errorsElsewhere(view, DHCP_TABS, dhcpTabSections, tab);
	const leases = usePoll(() => ({ load: () => loadDhcpLeases(ubus) }), [ubus], onExpired, LEASES_POLL_MS);
	const v4 = leases.data?.v4;
	const extras = useExtras(props, LEASES_LIST, v4?.status === 'ok' ? leaseRows(v4.data).map(leaseKeys) : undefined, { done: leases.refresh });
	usePageInput(input => {
		if (input === 'r' && tab === 'leases') extras.reload();
	});
	const editable = writable && view.loaded && !settling && !view.saving;
	const hosts = view.loaded ? view.sections[DHCP.hosts].rows : [];

	// an interface's server, once the form is there (also read-only)
	const went = useRef(false);
	const server = query?.[DHCP_SERVER_PARAM];
	useEffect(() => {
		if (!view.loaded || went.current || !server) return;
		const key = serverRowKey(view, server);
		if (!key && writable && settling) return; // (once an apply has ended)
		went.current = true;
		choose('servers');
		if (key) goTo(key);
		else if (writable) {
			const row = setUpServer(form, server);
			if (row >= 0) goTo(form.state.sections[DHCP.servers].rows[row].key);
		}
	}, [view.loaded, writable, settling]);

	const rows = v4 && mapSection(v4, items => leaseRows(items).map(l => {
		const a = staticLeaseAction(hostRowFor(hosts, l.lease.mac) >= 0, editable);
		return { ...l, action: a.button, cells: { ...l.cells, static: a.button ?? a.text ?? '' } };
	}));
	const rows6 = leases.data && mapSection(leases.data.v6, items => lease6Rows(items).map(l => {
		const a = staticLease6Action(l.lease, hostRowForLease6(hosts, l.lease), editable);
		return { ...l, action: a.button, cells: { ...l.cells, static: a.button ?? a.text ?? '' } };
	}));
	const toStatic = (l: { lease: Lease }) => {
		const key = makeStatic(form, l.lease);
		if (key) goTo(key);
	};
	const toStatic6 = (l: { lease: Lease6 }) => {
		const key = makeStatic6(form, l.lease);
		if (key) goTo(key);
	};
	const staticColumn = { key: 'static' as const, header: STATIC_LEASE() };
	// (the DUID and IAID after the action, as the web has them)
	const columns = [...leaseColumns, staticColumn, ...(rows?.status === 'ok' && hasLeaseIds(rows.data.map(r => r.lease)) ? leaseIdColumns : [])];
	const leaseLines: FormLine[] = tab !== 'leases' ? [] : [
		...(rows ? [
			{ key: 'leases', heading: ACTIVE_LEASES_TITLE() },
			// (with buttons, a row opens to show them, its own among them)
			...(extras.buttons && rows.status === 'ok' && rows.data.length ? rowEntries('leases', extras, rows.data, columns, leaseKeys, l => (l.action ? [{ label: l.action, run: () => toStatic(l) }] : []))
				: tableTail('leases', mapSection(rows, r => withCells(extras, r, leaseKeys)), [...columns, ...extras.columns], NO_LEASES(), l => (l.action ? () => toStatic(l) : undefined))),
			...extras.said().map((s, i) => ({ key: `leases-said${i}`, note: s })),
		] : []),
		...(rows6 ? [
			{ key: 'leases6', heading: ACTIVE_LEASES6_TITLE() },
			...tableTail('leases6', rows6, [...lease6Columns, staticColumn], NO_LEASES6(), l => (l.action ? () => toStatic6(l) : undefined), { max: { duid: 28 } }),
		] : []),
	];
	const enter = tab === 'leases' && (rows?.status === 'ok' || rows6?.status === 'ok') && editable ? keyHint('enter', t('sewr.tui.keys.hint.make_lease_static', 'on a lease: make it static')) : undefined;
	return {
		before: [
			line,
			elsewhere && { text: elsewhere, color: 'red' },
		],
		only: dhcpTabSections(tab),
		head: leaseLines,
		tail: [luci(DHCP_LEFT_TO_LUCI())],
		keys: [TAB_KEYS(), enter].filter(Boolean).join(SEP),
	};
}
