import { type Session, SignIn, t, Ubus } from '@sewr/core';
import { useRef } from 'preact/hooks';
import { useController, useStore } from '../hooks.ts';
import { useNavMode } from '../nav-mode.ts';
import { markerFrom } from '../shell.tsx';

interface Props {
	ubus: Ubus;
	notice?: string;
	onLogin: (s: Session) => void;
}

export function Login({ ubus, notice, onLogin }: Props) {
	const signIn = useController(() => new SignIn(ubus), [ubus]);
	const { busy, error } = useStore(signIn);
	const layout = useRef<HTMLElement>(null);
	useNavMode(layout);

	const submit = async (e: SubmitEvent) => {
		e.preventDefault();
		const form = new FormData(e.currentTarget as HTMLFormElement);
		const button = (e.currentTarget as HTMLFormElement).querySelector('button')!;
		const session = await signIn.submit(String(form.get('username')), String(form.get('password')));
		if (!session) return;
		markerFrom.r = button.getBoundingClientRect();
		onLogin(session);
	};

	// the shell's regions: the router's name heading the header as on every
	// page and the form below it, where the menu will be, so a theme's
	// sidebar is the same on both (as luci-theme-minimal's); the button can
	// hold a theme's marker while signing in (aria-busy)
	return (
		<main class="login layout" ref={layout}>
			<div class="site-header">
				<h1 class="brand">{location.hostname}</h1>
				<form class="login-form" onSubmit={submit} aria-busy={busy}>
					{notice && <p class="notice" data-state="warn">{notice}</p>}
					<input name="username" aria-label={t('sewr.core.common.username', 'Username')} placeholder={t('sewr.core.common.username', 'Username')} autocomplete="username" defaultValue="root" required />
					<input name="password" type="password" aria-label={t('sewr.core.common.password', 'Password')} placeholder={t('sewr.core.common.password', 'Password')} autocomplete="current-password" autofocus />
					{error && <p class="error" data-state="bad" role="alert">{error}</p>}
					<button type="submit" aria-busy={busy || undefined} disabled={busy}>{t('sewr.web.screens.login.sign_in', 'Sign in')}</button>
				</form>
			</div>
		</main>
	);
}
