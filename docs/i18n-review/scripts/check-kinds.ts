// The extractor's kinds against the review (phase 2: protected kinds;
// phase 3: asides, splits, split-ids, literals, rewordings; phase 4: leaks).
//
//   node docs/i18n-review/scripts/check-kinds.ts [--places]
//
// Runs catalogue() (ui/web/dev/i18n.ts) and compares each id's kind with
// changes.json: a `rekind-protected` change must have its `to` kind; an
// id no change names keeps its kind from before the rules
// (kinds-before.json, saved with the extractor as it was at the review).
// ACCEPTED lists the differences decided by the rubric, each with its
// reason. Phase 3's changes (those outside the package definitions, ext.d:
// phase 5) are checked by id: an aside's new id (from the change's `how`)
// has its kind and the old id is gone; a split's old id is gone and its
// parts (SPLIT_PARTS) have the split's English and kinds; a split-id's
// new id and old one each have their kind (SPLIT_IDS); a literal's id is
// gone; a rewording's id has its new English; no English says
// "contribution" (now "addition"). Phase 4's leaks (outside ext.d): each
// leak's messages (LEAK_IDS) have its kind and its English, or it's a key
// hint worded by keyHint (LEAK_KEYHINT). Phase 5, the package
// definitions (batches/extd.json's changes), against what the checker
// notes of the shipped ext.d files: a rekind's key has its kind, a split's
// old key is gone and its parts are one text's, with the split's English
// and kinds, the leak is a keyed example. Anything else is a failure
// (exit 1). --places prints each differing id's places
// and the kind each gives.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { catalogue, kindAt, messagesIn } from '../../../ui/web/dev/i18n.ts';
import { checkDefinition } from '../../../ui/core/src/ext.ts';

const HERE = join(import.meta.dirname, '..');
const UI = join(import.meta.dirname, '../../../ui');
interface Change { id: string; en: string; now: string; to: string; action: string; how: string; confidence: string; batch?: string; split?: { en: string; kind: string }[] }
const changes: Change[] = JSON.parse(readFileSync(join(HERE, 'changes.json'), 'utf8'));
const before: Record<string, string> = JSON.parse(readFileSync(join(HERE, 'kinds-before.json'), 'utf8'));
const byId = new Map(changes.map(c => [c.id, c]));
// phase 3's changes: those outside the package definitions (ext.d)
const PHASE3 = new Set(['rekind-aside', 'unhide', 'split', 'split-id', 'literal', 'reword']);
function phase3(ch: Change) { return PHASE3.has(ch.action) && ch.batch !== 'extd' && !ch.id.includes('/'); }

// differences settled by the review (rules.json's owner_settled and
// overreach_checked, rubric.md), id → reason
const SWEPT = 'a fragment assembled into a protected message outside its params, swept by the rule: harmless (rubric.md, settled after the firewall batch; rules.json';
const ACCEPTED: Record<string, string> = {
	'sewr.core.ext.sewr_has_this_contribution_built': 'owner_settled (ext.ts checkExtensions reasons): leave, error and state are both protected',
	'sewr.core.ext.which_comes_first_holds_the': 'owner_settled (ext.ts checkExtensions reasons): leave',
	'sewr.core.ext.comes_first_with_the_same': 'owner_settled (ext.ts checkExtensions reasons): leave',
	'sewr.core.ext.makes_the_same_contribution_and': 'owner_settled (ext.ts checkExtensions reasons): leave',
	'sewr.core.plugin-page.input_type': `${SWEPT} form-check: fed to oneOf in checkInput)`,
	'sewr.core.plugin-page.reply_kind': `${SWEPT} form-check: fed to oneOf in checkAction)`,
	'sewr.core.common.the_option': `${SWEPT} state-slot: part of a lock reason)`,
	'sewr.core.views.admin.options_of_set': `${SWEPT} call-arg: built outside the #act result's params)`,
	'sewr.core.views.admin.options_of_removed': `${SWEPT} call-arg: built outside the #act result's params)`,
	'sewr.core.router-notices.seen': 'owner_settled: confirm, the label of an action with an ask (question-shape)',
	'sewr.core.views.health-page.no_fix': 'owner_settled: no rename, "No fix offered:" is a state',
	'sewr.core.common.starting': 'its change moves the protected place to a new id (sewr.core.views.interfaces.starting_now, state); this one stays text for the busy labels',
};
// an id said only in other messages' params takes their kind (docs/i18n.md,
// Kinds of text: part of that message); listed, not a failure
const FRAGMENT = 'only a value in other messages\' params: their kind (part of the message), now that the message is protected';

const c = catalogue();
const rows: { id: string; was: string; now: string; want: string; why: string }[] = [];
let matched = 0, kept = 0, protectedChanges = 0;
for (const [id, now] of c.kinds) {
	const ch = byId.get(id);
	const was = before[id] ?? '(new id)';
	if (ch?.action === 'rekind-protected') {
		protectedChanges++;
		if (now === ch.to) matched++;
		else rows.push({ id, was, now, want: ch.to, why: `rekind-protected (${ch.confidence}): ${ch.how}` });
	} else if (ch && phase3(ch)) {
		// checked below
	} else if (ch) {
		if (now !== was) rows.push({ id, was, now, want: '(a later phase)', why: `${ch.action}: ${ch.how}` });
	} else if (was === '(new id)' || now === was) kept++;
	else rows.push({ id, was, now, want: was, why: 'no change: keeps its kind' });
}
// a rekind-protected id gone since: the message it's part of now, which
// must have the change's kind (checked with phase 4)
const MOVED: Record<string, string> = {
	'sewr.core.views.routing.not_shown_the_neighbour_table': 'sewr.core.views.routing.neighbours_need_grant', // a leak's sentence made whole (routing.ts:147-148)
	// the keep question's sentence, once cut around the countdown, made one message (web/src/changes.tsx, around()),
	// then said by core for both clients (views/changes.ts keepOfferedText)
	'sewr.web.changes.changes_applied_from_another_session': 'sewr.core.views.changes.keep_from_another_session',
	'sewr.web.changes.unless_confirmed_keep_them_if': 'sewr.core.views.changes.keep_from_another_session',
	'sewr.tui.changes.changes_applied_from_another_session': 'sewr.core.views.changes.keep_from_another_session',
	// one core message for what the web and the terminal each said (batches/web-tui-client.json's notes)
	'sewr.web.changes.this_browser_can_t_keep': 'sewr.core.views.changes.unchecked_apply',
	'sewr.tui.changes.what_the_changes_were_saved': 'sewr.core.views.changes.unchecked_apply',
	'sewr.web.changes.keep_the_changes': 'sewr.core.views.changes.keep_the_changes',
	'sewr.web.changes.undo_now': 'sewr.core.views.changes.undo_now',
	'sewr.web.job-dialog.no_package_action_yet': 'sewr.core.package-job.no_package_action_yet',
	'sewr.tui.job-output.no_package_action_yet': 'sewr.core.package-job.no_package_action_yet',
	'sewr.web.screens.system.restarting': 'sewr.core.views.restart.restarting',
	'sewr.tui.system.restarting': 'sewr.core.views.restart.restarting',
	'sewr.tui.firmware.can_t_load_the_firmware': 'sewr.core.views.firmware.cant_load_page',
	'sewr.tui.firmware.can_t_refresh_the_page': 'sewr.core.views.firmware.cant_refresh_page',
	'sewr.tui.firmware-owut.can_t_load_the_firmware': 'sewr.core.views.firmware-owut.cant_load_check',
};
const gone = changes.filter(ch => ch.action === 'rekind-protected' && !c.kinds.has(ch.id) && !MOVED[ch.id] && !ch.id.includes('/') && /^sewr\./.test(ch.id));

// each id's places and the kind each gives (printed with --places), and
// the ids said on their own somewhere
const placesOf = new Map<string, string[]>(), ownPlace = new Set<string>();
{
	const sources = (dir: string): string[] => readdirSync(dir).flatMap(f => {
		const p = join(dir, f);
		return statSync(p).isDirectory() ? sources(p) : /\.tsx?$/.test(f) && !f.endsWith('.d.ts') ? [p] : [];
	});
	for (const file of ['core/src', 'web/src', 'tui/src'].flatMap(r => sources(join(UI, r)))) {
		const code = readFileSync(file, 'utf8');
		for (const m of messagesIn(code, file)) {
			const at = `${file.slice(UI.length + 1)}:${code.slice(0, m.call.start).split('\n').length}`;
			if (!placesOf.has(m.id)) placesOf.set(m.id, []);
			if (!m.place.inMessage) ownPlace.add(m.id);
			placesOf.get(m.id)!.push(`${at} ${kindAt(m)}${m.place.marker ? ` (protect ${m.place.marker})` : ''}${m.place.inMessage ? ' (in a message)' : ''}`);
		}
	}
}

// --- phase 3
// each split's parts, in the split's order: the new ids (null: a part said
// by a value, not a message of its own: cron's {done})
const SPLIT_PARTS: Record<string, (string | null)[]> = {
	'sewr.core.services.pending_text': ['sewr.core.services.pending_newer_script', 'sewr.core.services.explain.pending_put_in_place'],
	'sewr.core.firewall.explain.custom_rules_help': ['sewr.core.firewall.explain.custom_rules_files', 'sewr.core.firewall.custom_rules_one_bad_rule'],
	'sewr.core.wireless.explain.a_file_on_the_router': ['sewr.core.wireless.explain.ca_cert_help', 'sewr.core.wireless.ca_cert_none_any_server'],
	'sewr.core.views.cron.cron_didn_t_restart_so': [null, 'sewr.core.views.cron.cron_didnt_restart'],
	'sewr.core.views.firewall-include.staged': ['sewr.core.views.firewall-include.staged_new_file', 'sewr.core.views.firewall-include.staged_rollback'],
	'sewr.core.views.scan.scan_note': ['sewr.core.views.scan.explain.scan_note', 'sewr.core.views.scan.scan_blocks_router'],
	'sewr.core.views.scan.scanned_at_the_router_s': ['sewr.core.views.scan.scanned_at', 'sewr.core.views.scan.explain.own_networks_among_them'],
	'sewr.core.views.services.new_script_in_place_old_runs': ['sewr.core.views.services.new_script_in_place', 'sewr.core.views.services.old_script_runs_until_restart'],
	'sewr.core.views.services.rc_local_exit': ['sewr.core.views.services.hint.rc_local_exit', 'sewr.core.views.services.rc_local_saved_at_once'],
	'sewr.core.views.admin.no_users': ['sewr.core.views.admin.no_other_users', 'sewr.core.views.admin.advice.add_user_by_hand'],
	'sewr.core.views.admin.explain.new_cert_note': ['sewr.core.views.admin.explain.new_cert_files', 'sewr.core.views.admin.new_cert_rollback'],
	'sewr.core.views.backup.reset_unsupported': ['sewr.core.views.backup.cant_reset_here', 'sewr.core.views.backup.advice.reinstall_resets'],
	'sewr.core.views.firmware.the_configuration_and_the_files': ['sewr.core.views.firmware.explain.settings_carry_over', 'sewr.core.views.firmware.packages_dont_carry_over'],
	'sewr.web.screens.action-panel.the_browser_didn_t_let': ['sewr.web.screens.action-panel.copy_refused', 'sewr.web.screens.action-panel.advice.select_and_copy'],
	'sewr.tui.action-panel.qr_unstyled': ['sewr.tui.action-panel.qr_no_inverse_video', 'sewr.tui.action-panel.advice.save_or_unicode'],
	'sewr.tui.action-panel.the_terminal_is_too_small': ['sewr.tui.action-panel.qr_too_small', 'sewr.tui.action-panel.advice.save_or_enlarge'],
	'sewr.tui.backup.r_to_retry': [null, 'sewr.tui.backup.hint.r_to_retry'],
	'sewr.tui.shell.no_page_here_g_lists': ['sewr.tui.shell.no_page_here', 'sewr.tui.shell.hint.g_lists_pages'],
};
// each split-id's ids and kinds: the new id's place, and the old id's that stay
const SPLIT_IDS: Record<string, { now: string; was: string }> = {
	'sewr.core.common.cancel': { now: 'confirm', was: 'text' },
	'sewr.core.history.the_record_lacks_its_options': { now: 'error', was: 'state' },
	'sewr.core.packages.a_download_is_running': { now: 'error', was: 'state' },
	'sewr.core.reply.action_busy': { now: 'error', was: 'state' },
	'sewr.web.screens.admin.remove_key': { now: 'text', was: 'confirm' },
	'sewr.core.common.revert': { now: 'confirm', was: 'text' },
};
const newIdOf = (ch: Change) => /new id:? (sewr\.[a-z0-9._-]*[a-z0-9_])/.exec(ch.how)?.[1];
const p3: string[] = [];
const done3: Record<string, number> = {};
const has = (id: string) => c.english.has(id);
const want = (ok: boolean, what: string) => { if (!ok) p3.push(what); return ok; };
for (const ch of changes.filter(phase3)) {
	let ok = true;
	const kindOf = (id: string) => c.kinds.get(id) ?? '(gone)';
	if (ch.action === 'rekind-aside' || ch.action === 'unhide') {
		const id = newIdOf(ch);
		ok = want(!!id, `${ch.id}: ${ch.action} names no new id`) && want(kindOf(id!) === ch.to, `${ch.id}: its new id ${id} is ${kindOf(id!)}, wants ${ch.to}`)
			&& want(!has(ch.id), `${ch.id}: ${ch.action}, still in the catalogue`);
	} else if (ch.action === 'split') {
		const parts = SPLIT_PARTS[ch.id];
		ok = want(!!parts && parts.length === ch.split?.length, `${ch.id}: split, its parts not listed (SPLIT_PARTS)`) && want(!has(ch.id), `${ch.id}: split, still in the catalogue`);
		if (ok) parts!.forEach((id, i) => {
			const part = ch.split![i]!;
			if (id === null) return;
			ok = want(kindOf(id) === part.kind, `${ch.id}: part ${id} is ${kindOf(id)}, wants ${part.kind}`) && ok;
			ok = want(c.english.get(id) === part.en, `${ch.id}: part ${id} says “${c.english.get(id)}”, wants “${part.en}”`) && ok;
		});
	} else if (ch.action === 'split-id') {
		const id = newIdOf(ch), k = SPLIT_IDS[ch.id];
		ok = want(!!id && !!k, `${ch.id}: split-id, no new id or kinds (SPLIT_IDS)`)
			&& want(kindOf(id!) === k!.now, `${ch.id}: its new id ${id} is ${kindOf(id!)}, wants ${k!.now}`)
			&& want(kindOf(ch.id) === k!.was, `${ch.id}: is ${kindOf(ch.id)}, wants ${k!.was}`)
			&& want(c.english.get(id!) === c.english.get(ch.id), `${ch.id}: its new id ${id} says other English`);
	} else if (ch.action === 'literal') {
		ok = want(!has(ch.id), `${ch.id}: literal, still in the catalogue`);
	} else if (ch.action === 'reword') {
		const en = /^English: (.*)$/.exec(ch.how)?.[1];
		ok = want(c.english.get(ch.id) === en, `${ch.id}: says “${c.english.get(ch.id)}”, wants “${en}”`);
	}
	if (ok) done3[ch.action] = (done3[ch.action] ?? 0) + 1;
}
for (const [id, en] of c.english) want(!/contribution/i.test(en), `${id}: says “contribution” (now “addition”): ${en}`);

// --- phase 4: the leaks (outside the package definitions, ext.d: phase 5)
// each leak's messages now: the ids that word it at its place (a leak of
// several pieces has several). Each must be in the catalogue with the
// leak's `to` kind (LEAK_KIND where it's decided otherwise), and the
// leak's English (`en`, the alternatives split at " / ") must be one of
// their messages, a sample value or a value in it standing for a
// placeholder (LEAK_NO_EN: an `en` that describes rather than quotes).
const LEAK_IDS: Record<string, string[]> = {
	'ui/core/src/views/firmware-owut.ts:222': ['sewr.core.views.firmware-owut.question_now'],
	'core/src/views/firmware-owut.ts:222': ['sewr.core.views.firmware-owut.question_now'],
	'ui/core/src/views/firmware.ts:223': ['sewr.core.views.firmware.image_now'],
	'ui/core/src/views/backup.ts:31': ['sewr.core.views.backup.downloading_size'],
	'ui/core/src/views/backup.ts:36': ['sewr.core.views.backup.uploading_size'],
	'ui/core/src/plugin-page.ts:875': ['sewr.core.plugin-page.input_choice_not_int32'],
	'ui/core/src/history.ts:134': ['sewr.core.history.no_value'],
	'ui/core/src/notices.ts:237': ['sewr.core.notices.trying'],
	'ui/core/src/reply.ts:175': ['sewr.core.reply.field_not_a_list', 'sewr.core.reply.field_a_list'],
	'ui/core/src/plugin-page.ts:2832': ['sewr.core.plugin-page.answer_has_no_value'],
	'ui/core/src/plugin-page.ts:2836': ['sewr.core.plugin-page.answer_refused'],
	'ui/core/src/plugin-page.ts:2419': ['sewr.core.plugin-page.reply_has_no', 'sewr.core.plugin-page.reply_key_not_json'],
	'ui/core/src/packages.ts:93': ['sewr.core.packages.too_many_to_list'],
	'ui/core/src/list-slot.ts:110': ['sewr.core.list-slot.button_reply_here', 'sewr.core.list-slot.button_upload_here', 'sewr.core.list-slot.button_confirm_field_here'],
	'ui/core/src/list-slot.ts:122': ['sewr.core.check.not_in_row_parent', 'sewr.core.list-slot.row_button_takes_row'],
	'ui/core/src/proto-slot.ts:202': ['sewr.core.proto-slot.not_in_the_row', 'sewr.core.check.not_in_row_parent', 'sewr.core.proto-slot.default_not_in_the_row', 'sewr.core.proto-slot.default_is_secret', 'sewr.core.proto-slot.status_not_rows'],
	'ui/core/src/plugin-page.ts:505': ['sewr.core.plugin-page.generate_takes_row_values', 'sewr.core.plugin-page.no_field_in_the_row', 'sewr.core.plugin-page.input_default_not_int32', 'sewr.core.plugin-page.router_choices_own_object', 'sewr.core.plugin-page.then_cycle', 'sewr.core.plugin-page.field_default_no_rows'],
	'ui/core/src/ext-check.ts:160': ['sewr.core.ext-check.unknown_what'],
	'ui/core/src/dhcp.ts:464': ['sewr.core.dhcp.example.lease_time_help'],
	'ui/core/src/dhcp.ts:530': ['sewr.core.dhcp.explain.hop_limit_help'],
	'ui/core/src/dhcp.ts:197': ['sewr.core.dhcp.ipv6_mode_on'],
	'ui/core/src/dhcp.ts:205': ['sewr.core.dhcp.ipv6_column_master'],
	'ui/core/src/dhcp.ts:216': ['sewr.core.dhcp.ipv6_modes'],
	'ui/core/src/dhcp-daemons.ts:400': ['sewr.core.dhcp-daemons.arch_choice'],
	'ui/core/src/firewall.ts:349': ['sewr.core.firewall.set_family_any_short', 'sewr.core.firewall.family_ipv4_only', 'sewr.core.firewall.family_ipv6_only'],
	'ui/core/src/firewall.ts:1325': ['sewr.core.firewall.example.dest_ports_help'],
	'ui/core/src/firewall.ts:1261': ['sewr.core.common.example.placeholder_eg_address'],
	'ui/core/src/firewall.ts:1432': ['sewr.core.common.example.placeholder_eg_address'],
	'ui/core/src/firewall.ts:1467': ['sewr.core.common.example.placeholder_eg_path'],
	'ui/core/src/interfaces.ts:493': ['sewr.core.interfaces.bridge_vlan'],
	'ui/core/src/interfaces.ts:496': ['sewr.core.interfaces.device_type_unset'],
	'ui/core/src/interfaces.ts:740': ['sewr.core.interfaces.summary_on_device'],
	'ui/core/src/interfaces.ts:366': ['sewr.core.interfaces.vlan_id'],
	'ui/core/src/routes.ts:193': ['sewr.core.routes.target_and_metric'],
	'ui/core/src/routes.ts:246': ['sewr.core.routes.action_table'],
	'ui/core/src/routes.ts:248': ['sewr.core.routes.summary_from', 'sewr.core.routes.summary_source'],
	'ui/core/src/routes.ts:293': ['sewr.core.common.example.placeholder_eg_address'],
	'ui/core/src/routes.ts:318': ['sewr.core.routes.rule_unicast'],
	'ui/core/src/routes.ts:321': ['sewr.core.routes.any_interface'],
	'ui/core/src/wireless.ts:336': ['sewr.core.wireless.summary_channel'],
	'ui/core/src/wireless.ts:372': ['sewr.core.wireless.summary_client'],
	'ui/core/src/wireless.ts:277': ['sewr.core.wireless.summary_open'],
	'ui/core/src/wireless.ts:420': ['sewr.core.common.required'],
	'ui/core/src/wireless.ts:441': ['sewr.core.wireless.no_double_quote'],
	'ui/core/src/wireless.ts:517': ['sewr.core.wireless.four_hex_digits'],
	'core/src/views/dhcp-leases.ts:65,73': ['sewr.core.views.leases.static'],
	'core/src/views/form.ts:39': ['sewr.core.common.none_listed'],
	'core/src/views/graphs.ts:205,210': ['sewr.core.views.graphs.used_series', 'sewr.core.views.graphs.busy_series'],
	'core/src/views/interfaces.ts:194-197': ['sewr.core.views.interfaces.dot_up', 'sewr.core.views.interfaces.dot_error', 'sewr.core.views.interfaces.dot_starting', 'sewr.core.views.interfaces.dot_down'],
	'core/src/views/leases.ts:36': ['sewr.core.views.leases.never_expires'],
	'core/src/views/plugin-page.ts:136': ['sewr.core.views.plugin-page.ended', 'sewr.core.views.plugin-page.finished'],
	'core/src/views/routing.ts:147-148': ['sewr.core.views.routing.neighbours_need_grant'],
	'core/src/views/routing.ts:176': ['sewr.core.routes.action_table'],
	'ui/core/src/views/admin.ts:799': ['sewr.core.views.admin.cert_expired'],
	'ui/core/src/views/logins.ts:53': ['sewr.core.views.logins.summary_changes', 'sewr.core.views.logins.summary_reads'],
	'ui/core/src/views/backup.ts:25': ['sewr.core.views.backup.entry_directory'],
	'ui/core/src/views/firmware.ts:181': ['sewr.core.views.firmware.test_passed', 'sewr.core.views.firmware.test_failed'],
	'ui/core/src/views/firmware.ts:243': ['sewr.core.views.firmware.device_unknown'],
	'ui/core/src/views/firmware.ts:421': ['sewr.core.views.firmware.pasted_matches'],
	'ui/core/src/views/packages.ts:50': ['sewr.core.views.packages.package_words.starting', 'sewr.core.views.packages.package_words.earlier'],
	'ui/core/src/views/packages.ts:83': ['sewr.core.views.packages.detail_dependency', 'sewr.core.views.packages.detail_installed_as'],
	'ui/core/src/views/packages.ts:358': ['sewr.core.views.packages.dependency_conflict'],
	'ui/core/src/views/packages.ts:546': ['sewr.core.views.packages.upload_size_installed', 'sewr.core.views.packages.details_words.none'],
	'ui/tui/src/firmware.tsx:236': ['sewr.tui.firmware.example.image_placeholder'],
	'ui/web/src/changes.tsx:249': ['sewr.web.changes.ok'],
	'ui/web/src/list-extras.tsx:11': ['sewr.web.blocks.actions'],
	'ui/web/src/screens/action-panel.tsx:87': ['sewr.web.screens.action-panel.copied'],
	'ui/web/src/screens/action-panel.tsx:151': ['sewr.core.common.none_listed'],
	'ui/web/src/screens/clients.tsx:56': ['sewr.core.views.overview.no_ssid'],
	'ui/web/src/screens/overview.tsx:200': ['sewr.core.views.overview.no_ssid'],
	'ui/tui/src/action-panel.tsx:207': ['sewr.core.common.none_listed'],
	'ui/tui/src/cron.tsx:102': ['sewr.tui.cron.task_off'],
	'ui/tui/src/form.tsx:192': ['sewr.tui.form.new_row'],
	'ui/tui/src/items.tsx:523': ['sewr.tui.items.position'],
	'ui/tui/src/items.tsx:537': ['sewr.tui.items.add_entry'],
	'ui/tui/src/parts.tsx:95': ['sewr.tui.backup.hint.r_to_retry'],
	'ui/tui/src/changes.tsx:161': ['sewr.tui.keys.hint.ok'],
	'ui/tui/src/shell.tsx:758': ['sewr.tui.shell.demo'],
};
// a hand-written key hint now keyHint(key, a button's label): the hint's
// wrapper and the terminal's key_action format, no message of its own;
// checked in its file: the English gone, keyHint there
const LEAK_KEYHINT: Record<string, { file: string; gone: string; now: string }> = {
	'ui/tui/src/admin-extras.tsx:97': { file: 'tui/src/admin-extras.tsx', gone: '(enter: {', now: 'keyHint(\'enter\', `${asAction(KEY_WORDS.remove)}' },
	'ui/tui/src/items.tsx:507': { file: 'tui/src/items.tsx', gone: '(N {', now: 'keyHint(\'N\', asAction(fd.generate.label))' },
};
// a leak given another kind than its `to`, and why
const LEAK_KIND: Record<string, [string, string]> = {
	'core/src/views/firmware-owut.ts:222': ['confirm', 'the same leak as ui/core/src/views/firmware-owut.ts:222 (to: confirm): it informs, a question\'s detail (rubric.md, after the views-system batch), as firmware.ts:223\'s image_now'],
};
// a leak's `en` that describes the text rather than quoting it
const LEAK_NO_EN = new Set([
	'ui/core/src/dhcp.ts:197', 'ui/core/src/interfaces.ts:496',
]);
// a part of a leak's `en` worded elsewhere, and where
const LEAK_EN_ELSEWHERE: Record<string, Record<string, string>> = {
	'core/src/views/routing.ts:147-148': { 'page.': 'phase 3\'s sewr.core.views.routing.explain.static_routes_are_set_on (an explain, the page\'s title its {page})' },
	'ui/tui/src/changes.tsx:161': { '{key} OK': 'the key put in by keyHint (sewr.tui.keys.key_action), its action sewr.tui.keys.hint.ok' },
};
const DEFS = 'packages/';
const leaks = changes.filter(ch => ch.action === 'leak' && !ch.id.startsWith(DEFS));
const p4: string[] = [];
let done4 = 0;
const want4 = (ok: boolean, what: string) => { if (!ok) p4.push(what); return ok; };
// a message's English as a pattern: each placeholder any text
const pattern = (en: string) => en.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[a-z_0-9]+\}/g, '.+');
for (const [was, now] of Object.entries(MOVED)) want4(c.kinds.get(now) === byId.get(was)?.to, `${was}: moved to ${now}, which is ${c.kinds.get(now) ?? '(gone)'}, wants ${byId.get(was)?.to}`);
const norm = (en: string) => en.replace(/\$\{([^}]*)\}/g, '{$1}').trim().replace(/^[,·]\s*/, '');
for (const ch of leaks) {
	const keyHinted = LEAK_KEYHINT[ch.id];
	if (keyHinted) {
		const code = readFileSync(join(UI, keyHinted.file), 'utf8');
		const ok = want4(!code.includes(keyHinted.gone), `${ch.id}: “${keyHinted.gone}” still in ${keyHinted.file}`) && want4(code.includes(keyHinted.now), `${ch.id}: no ${keyHinted.now} in ${keyHinted.file}`);
		if (ok) done4++;
		continue;
	}
	const ids = LEAK_IDS[ch.id];
	if (!want4(!!ids, `${ch.id}: leak, its messages not listed (LEAK_IDS)`)) continue;
	const kind = LEAK_KIND[ch.id]?.[0] ?? ch.to;
	let ok = true;
	for (const id of ids!) ok = want4(c.kinds.get(id) === kind, `${ch.id}: ${id} is ${c.kinds.get(id) ?? '(gone)'}, wants ${kind}`) && ok;
	if (ch.en && !LEAK_NO_EN.has(ch.id)) for (const alt of ch.en.split(' / ').map(norm).filter(x => !LEAK_EN_ELSEWHERE[ch.id]?.[x])) {
		const words = ids!.map(id => c.english.get(id) ?? '');
		const said = words.some(w => w === alt || new RegExp(`^${pattern(w)}$`).test(alt) || new RegExp(pattern(alt)).test(w));
		ok = want4(said, `${ch.id}: “${alt}” is none of ${words.map(w => `“${w}”`).join(', ')}`) && ok;
	}
	if (ok) done4++;
}

// --- phase 5: the package definitions' kinds
const REPO = join(import.meta.dirname, '../../..');
const extd: { changes: Change[] } = JSON.parse(readFileSync(join(HERE, 'batches/extd.json'), 'utf8'));
const defNoted = readdirSync(join(REPO, 'packages')).flatMap(p => {
	const dir = `packages/${p}/root/usr/share/sewr/ext.d`;
	let files: string[] = [];
	try {
		files = readdirSync(join(REPO, dir)).filter(f => f.endsWith('.json'));
	} catch {
		return [];
	}
	return files.flatMap(f => {
		const r = checkDefinition(f, JSON.parse(readFileSync(join(REPO, dir, f), 'utf8')), { noted: true });
		if (!r.ok) throw new Error(`${dir}/${f}: ${r.error}`);
		return (r.def.noted ?? []).map(n => ({ ...n, file: `${dir}/${f}` }));
	});
});
const p5: string[] = [];
let done5 = 0;
const want5 = (ok: boolean, what: string) => { if (!ok) p5.push(what); return ok; };
for (const ch of extd.changes) {
	let ok: boolean;
	if (ch.action === 'leak') {
		const [file, at] = ch.id.split(' ');
		const n = defNoted.find(x => x.file === file && x.at === at);
		ok = want5(!!n?.key && n.kind === ch.to, `${ch.id}: ${n ? `${n.kind}${n.key ? '' : ', no key'}` : 'not a text'}, wants a keyed ${ch.to}`);
	} else if (ch.action === 'split') {
		const parts = new Map<string, typeof defNoted>();
		for (const n of defNoted) if (n.part) parts.set(`${n.file} ${n.part.of}`, [...(parts.get(`${n.file} ${n.part.of}`) ?? []), n]);
		const wanted = JSON.stringify(ch.split!.map(x => [x.en, x.kind]));
		ok = want5(!defNoted.some(x => x.key === ch.id), `${ch.id}: the old key is still used`);
		ok = want5([...parts.values()].some(ps => JSON.stringify(ps.map(x => [x.text, x.kind])) === wanted), `${ch.id}: no text in parts ${wanted}`) && ok;
	} else {
		const ns = defNoted.filter(x => x.key === ch.id);
		ok = want5(ns.length > 0 && ns.every(x => x.kind === ch.to), `${ch.id}: ${ns.map(x => x.kind).join(', ') || 'gone'}, wants ${ch.to}`);
	}
	if (ok) done5++;
}

const reason = (id: string) => ACCEPTED[id] ?? (ownPlace.has(id) ? undefined : FRAGMENT);
const failures = rows.filter(r => !reason(r.id) && r.want !== '(a later phase)');
console.log(`ids ${c.kinds.size}; rekind-protected in the catalogue ${protectedChanges}, with their kind ${matched}; unchanged ids keeping their kind ${kept}`);
for (const r of rows) {
	const note = r.want === '(a later phase)' ? 'later phase' : reason(r.id) ? `accepted: ${reason(r.id)}` : 'DIFFERS';
	console.log(`${note.startsWith('DIFF') ? '!' : ' '} ${r.id}: was ${r.was}, now ${r.now}, wants ${r.want} [${note}] ${r.why.slice(0, 160)}`);
	if (process.argv.includes('--places')) for (const p of placesOf.get(r.id) ?? []) console.log(`      ${p}`);
}
if (gone.length) console.log(`rekind-protected ids not in the catalogue: ${gone.map(g => g.id).join(', ')}`);
console.log(`${failures.length} unexplained differences`);
console.log(`phase 3 (outside ext.d), done: ${Object.entries(done3).map(([a, n]) => `${a} ${n}/${changes.filter(ch => phase3(ch) && ch.action === a).length}`).join(', ')}`);
for (const p of p3) console.log(`! ${p}`);
console.log(`${p3.length} phase 3 problems`);
console.log(`phase 4 (leaks outside ext.d), done: ${done4}/${leaks.length}`);
for (const [id, [kind, why]] of Object.entries(LEAK_KIND)) console.log(`  ${id}: ${kind}, not its to: ${why}`);
for (const p of p4) console.log(`! ${p}`);
console.log(`${p4.length} phase 4 problems`);
console.log(`phase 5 (the package definitions), done: ${done5}/${extd.changes.length}`);
for (const p of p5) console.log(`! ${p}`);
console.log(`${p5.length} phase 5 problems`);
process.exit(failures.length || p3.length || p4.length || p5.length ? 1 : 0);
