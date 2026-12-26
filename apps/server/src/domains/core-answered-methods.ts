import type { ServerMethod } from '@caxri/protocol';

/**
 * Server-owned methods that Server Core answers itself, in `server-core.ts` or the Host, Agent endpoint, mobile access,
 * and Extension Host view routers, and never forwards to a domain service. Families that Core owns as a whole are
 * template-literal prefixes, so a new method inside one needs no edit here; every other method is listed by name.
 *
 * Everything else is `CoreForwardedMethod`, derived as the complement, so adding a domain-served registry method needs
 * no name list. A new Core-local method that is missing here (and from the `server-core.ts` switch) fails compilation
 * at the `default` branch, because `DomainHandlers` has no handler for it to forward to (it is in `CoreOnlyMethod`).
 */
export type CoreHandledMethod = Extract<
    ServerMethod,
    | `agent.control.${string}`
    | `agent.dispatch.${string}`
    | `agent.message.${string}`
    | `agent.secret.${string}`
    | `agent.session.${string}`
    | `mobile.${string}`
    | `viewContainers.${string}`
    | 'agent.context'
    | 'agent.delegation.access.create'
    | 'agent.delegation.access.list'
    | 'agent.delegation.access.revoke'
    | 'agent.delegation.answer'
    | 'agent.delegation.approve'
    | 'agent.delegation.ask'
    | 'agent.delegation.askCancel'
    | 'agent.delegation.askWait'
    | 'agent.delegation.create'
    | 'agent.delegation.list'
    | 'agent.delegation.history'
    | 'agent.delegation.presets'
    | 'agent.delegation.questions'
    | 'agent.delegation.redirect'
    | 'agent.delegation.result'
    | 'agent.delegation.status'
    | 'agent.delegation.stop'
    | 'agent.delegation.transcript'
    | 'agent.delegation.wait'
    | 'agent.grant'
    | 'agent.grants'
    | 'agent.htmlRender.create'
    | 'agent.list'
    | 'agent.revoke'
    | 'desktop.focus'
    | 'desktop.openFile'
    | 'desktop.openPath'
    | 'desktop.openProject'
    | 'desktop.status'
    | 'events.query'
    | 'events.recover'
    | 'extensions.retry'
    | 'files.openWithDefaultApp'
    | 'files.reveal'
    | 'host.status'
    | 'host.stop'
    | 'project.openInEditor'
    | 'project.openRoot'
    | 'project.query'
    | 'requests.cancel'
    | 'session.importConversation'
    | 'session.query'
    | 'terminal.preview'
    | 'terminal.query'
    | 'terminal.send'
>;
export type CoreForwardedMethod = Exclude<ServerMethod, CoreHandledMethod>;

/**
 * Core-handled methods whose `server-core.ts` case still hands the request (as-is or rewritten) to a domain handler of
 * the same name, so the domain table must keep serving them.
 */
type CoreForwardingMethod = Extract<CoreHandledMethod, 'terminal.preview'>;

/**
 * Every Server operation Server Core answers without a domain handler: the Core-handled methods minus the ones it
 * forwards, plus the two Desktop-delegated operations `invokeDesktopOperation` answers itself (the system-language
 * report and the paired-device revoke). This is the single source the domain layer excludes from `DomainOperation`, so
 * a new method in a Core-owned family (`mobile.*`, `agent.session.*`, ...) or a new name above needs no domain handler
 * or stub.
 *
 * The set lives in the domain layer, not in `core/`, because the architecture boundary lets Core import domains but
 * never the reverse, and `DomainOperation` must exclude it.
 */
export type CoreOnlyMethod =
    | Exclude<CoreHandledMethod, CoreForwardingMethod>
    | 'app.systemLanguages.update'
    | 'mobile.device.revoke.apply';
