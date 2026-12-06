// The protocol layer, @sewr/client (ui/client): the ubus client, sessions,
// UCI staging and applying, uploads, jobs, polling and the error
// convention. Imported by path, not by package name: tools/sewr-ext-check.ts
// runs core's checker with plain Node from a checkout that has nothing
// installed (sewr.mk), where no node_modules resolves @sewr/client.
export * from '../../client/src/index.ts';
