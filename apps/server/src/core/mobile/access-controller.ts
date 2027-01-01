import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';

import type { MobileSubscriptionResource } from '@caxri/mobile-transport';
import type { Principal } from '@caxri/protocol';
import { assertNever, CaxriError } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';

import type { MobileDeviceStore } from '../../domains/db';
import type { ServerDesktopRouter } from '../desktop-router';
import type { ServerDomainService } from '../domain-service';
import type { ExtensionService } from '../extensions/service';
import type { MobileAccessController } from './access-controller-contract';
import { createMobileAccessPersistence } from './access-persistence';
import { listMobileAgentActions, terminalForPrincipal } from './action-requests';
import {
    agentChatTerminalProjectRoot,
    beginMobileAgentChatWatch,
    invokeMobileAgentChatRequest,
    isMobileAgentChatRead,
    isMobileAgentChatRequest,
} from './agent-chat-requests';
import { createMobileAgentUsageRequests } from './agent-usage-requests';
import { createAllProjectsGrantFollower, isProjectSetChange } from './all-projects-grant';
import { invokeMobileAttentionRequest } from './attention-requests';
import { createMobileAuthorityQueue } from './authority-queue';
import { invokeMobileBotInboxRequest } from './bot-inbox-requests';
import { invokeMobileChangesRequest } from './changes-requests';
import { createMobileComputerName } from './computer-name';
import { invokeMobileDashboardRequest } from './dashboard-requests';
import { invokeMobileDesktopUpdateRequest } from './desktop-update-requests';
import { invokeMobileDeviceActionRequest } from './device-action-requests';
import { MobileDeviceRegistry } from './device-registry';
import { createMobileDiagnosticsReports } from './diagnostics-reports';
import { invokeMobileFileRequest } from './file-requests';
import { MobileGateway } from './gateway';
import { createMobileHostStatusReader } from './host-status';
import { createPairedPrincipalGuard } from './paired-principal-guard';
import { invokeMobilePanelRequest } from './panel-requests';
import { createMobilePreviewRequests } from './preview';
import { createMobilePairing, invokeMobileProjectRequest } from './project-requests';
import { mergeMobilePullRequest, readMobilePullRequest } from './pull-request-requests';
import { createRelaySettingFollower, handleMobileSpeedTest } from './relay';
import { sessionForPrincipal } from './session-management';
import { invokeMobileSessionRequest, isMobileSessionRequest } from './session-requests';
import {
    authorizeMobileSubscriptionResource,
    isMobileSubscriptionEvent,
    mobileSubscriptionMethod,
} from './subscription-authority';
import { invokeMobileTerminalRequest } from './terminal-requests';
import { invokeMobileTimelineRequest } from './timeline-requests';
import { createMobileUpdateRequests } from './update-bundle';
import { invokeMobileUploadRequest } from './upload-requests';
import { createMobileVideoRequests } from './video';
import { listMobileWorkbenchRoots, selectMobileWorkbenchRoot } from './workbench-root-requests';

const requiredGateway = (gateway: MobileGateway | undefined): MobileGateway => {
    if (!gateway) throw new CaxriError('UNAVAILABLE', 'Mobile access is unavailable');
    return gateway;
};

/**
 * Owns the default-off LAN listener and keeps paired-device authorization out of the general Server dispatcher.
 */
export const openMobileAccessController = (options: {
    logger?: Pick<StructuredLogger, 'write'>;
    hostDisplayName?: string;
    /**
     * Forwarded to `MobileGateway`; lets a caller fold the authenticated Mobile connection count into a broader
     * idle-exit or diagnostics signal alongside `ControlServer`'s own client count.
     */
    onConnectionCountChanged?: (count: number) => void;
    selectAddress?: () => string;
    store: MobileDeviceStore;
    /**
     * Directory holding the Android update bundle shipped with this Desktop build, when there is one.
     */
    updateDirectory?: string;
    /**
     * Reaches Desktop Main for `mobile.desktopUpdate.*`; unset (and so `offline`) until Server Core starts routing.
     */
    desktopRouter?: () => Pick<ServerDesktopRouter, 'installUpdate' | 'update'> | undefined;
}): MobileAccessController => {
    const registry = MobileDeviceRegistry.open({ store: options.store });
    let gateway: MobileGateway | undefined;
    let getExtensionService: (() => ExtensionService | undefined) | undefined;
    let attachedDomainService: ServerDomainService | undefined;
    const computerName = createMobileComputerName(
        () => attachedDomainService,
        options.hostDisplayName ?? hostname(),
    );
    const updateRequests = createMobileUpdateRequests(options.updateDirectory);
    const readAgentUsage = createMobileAgentUsageRequests({
        ...(options.logger && { logger: options.logger }),
    });
    const accessPersistence = createMobileAccessPersistence(registry, options.logger);
    const previews = createMobilePreviewRequests({
        logger: options.logger,
        random: randomBytes,
        registry,
    });
    const videos = createMobileVideoRequests({
        logger: options.logger,
        random: randomBytes,
        registry,
    });
    const readHostStatus = createMobileHostStatusReader(options.logger);
    const diagnosticsReports = createMobileDiagnosticsReports(options.logger);
    let isClosed = false;
    let applyRelaySetting: (() => void) | undefined;
    let followAllProjects: (() => void) | undefined;
    let stopFollowingDevices: (() => void) | undefined;
    const assertOpen = (): void => {
        if (isClosed) throw new CaxriError('UNAVAILABLE', 'Mobile access is shutting down');
    };
    const { abortOperations, runRevocableOperation, withAuthority } = createMobileAuthorityQueue();
    const { currentPairedPrincipal, readAsPaired } = createPairedPrincipalGuard(registry);
    const authorizeSubscription = (
        principal: Principal,
        resource: MobileSubscriptionResource,
        domainService: ServerDomainService,
    ): Promise<void> =>
        authorizeMobileSubscriptionResource(
            domainService,
            currentPairedPrincipal(principal, mobileSubscriptionMethod(resource)),
            resource,
        );
    return {
        authorizePairedDeviceMethod: (principal, method) => {
            currentPairedPrincipal(principal, method);
        },
        attach: (
            adapter,
            bootId,
            protocolIdentity,
            domainService,
            terminalExecution,
            resolveExtensionService,
        ) => {
            assertOpen();
            getExtensionService = resolveExtensionService;
            attachedDomainService = domainService;
            void computerName.refresh();
            gateway = new MobileGateway({
                logger: options.logger,
                adapters: { server: adapter },
                bootId,
                ...(options.onConnectionCountChanged && {
                    onConnectionCountChanged: options.onConnectionCountChanged,
                }),
                protocolIdentity,
                registry,
                terminalExecution,
                authorizePairedDeviceMethod: (principal, method) => {
                    currentPairedPrincipal(principal, method);
                },
                authorizeSubscription: (principal, resource) =>
                    authorizeSubscription(principal, resource, domainService),
                agentChatProjectRoot: (principal, terminalId) =>
                    agentChatTerminalProjectRoot(
                        domainService,
                        currentPairedPrincipal(principal, 'mobile.agentChat.read'),
                        terminalId,
                    ),
                beginAgentChatSubscription: (principal, terminalId) =>
                    beginMobileAgentChatWatch(
                        domainService,
                        currentPairedPrincipal(principal, 'mobile.agentChat.read'),
                        terminalId,
                    ),
                beginConversationSubscription: async (principal, sessionId) => {
                    const current = currentPairedPrincipal(principal, 'mobile.timeline.read');
                    await sessionForPrincipal(domainService, current, sessionId);
                    const watched = await domainService.request('mobile.timeline.watchInternal', {
                        sessionId,
                        principal: current,
                    });
                    const close = () => {
                        if (!watched.terminalId) return;
                        void domainService
                            .request('mobile.timeline.unwatchInternal', {
                                terminalId: watched.terminalId,
                            })
                            .catch(() => {});
                    };
                    try {
                        currentPairedPrincipal(current, 'mobile.timeline.read');
                    } catch (error) {
                        close();
                        throw error;
                    }
                    return close;
                },
                matchesSubscriptionEvent: async (principal, resource, event) => {
                    await authorizeSubscription(principal, resource, domainService);
                    return isMobileSubscriptionEvent(domainService, principal, resource, event);
                },
                ...(options.selectAddress && { selectAddress: options.selectAddress }),
                updateSource: updateRequests.readSource,
            });
            applyRelaySetting = createRelaySettingFollower(gateway, domainService);
            applyRelaySetting();
            const allProjectsGrants = createAllProjectsGrantFollower(
                registry,
                domainService,
                options.logger,
            );
            followAllProjects = allProjectsGrants.follow;
            stopFollowingDevices = registry.onDevicesChanged(allProjectsGrants.follow);
            allProjectsGrants.follow();
            void withAuthority(() => accessPersistence.restore(isClosed ? undefined : gateway));
        },
        close: () =>
            withAuthority(async () => {
                isClosed = true;
                followAllProjects = undefined;
                stopFollowingDevices?.();
                abortOperations();
                await Promise.all([gateway?.close(), previews.clear(), videos.clear()]);
            }),
        publish: (event) => {
            if (event.event === 'settings.changed') {
                applyRelaySetting?.();
                // Phones re-read the dashboard on this event, so it waits until the follower holds the new name.
                void computerName.refresh().then((changed) => changed && gateway?.publish(event));
                return;
            }
            if (isProjectSetChange(event)) followAllProjects?.();
            gateway?.publish(event);
        },
        invokeControl: async (
            request,
            context,
            domainService,
            resolveAgentEndpoint,
            forwardOperation,
        ) => {
            /**
             * Chat mutations take the same authority order as an attention answer, so a revoke that lands first always
             * wins; a read needs no serialization. Every `mobile.agentChat.*` method routes here, and
             * `invokeMobileAgentChatRequest` switches over them exhaustively.
             */
            if (isMobileAgentChatRequest(request)) {
                requiredGateway(gateway);
                const invoke = async () => {
                    assertOpen();
                    const principal = currentPairedPrincipal(context.principal, request.method);
                    return invokeMobileAgentChatRequest(
                        request,
                        principal,
                        domainService,
                        forwardOperation,
                        () => currentPairedPrincipal(principal, request.method),
                    );
                };
                return isMobileAgentChatRead(request) ? invoke() : withAuthority(invoke);
            }
            if (isMobileSessionRequest(request)) {
                requiredGateway(gateway);
                return invokeMobileSessionRequest(request, context, domainService, {
                    assertOpen,
                    currentPairedPrincipal,
                    runRevocableOperation,
                });
            }
            const activeGateway = requiredGateway(gateway);
            switch (request.method) {
                case 'mobile.access.status':
                    return activeGateway.status();
                case 'mobile.access.enable':
                    return withAuthority(() => {
                        assertOpen();
                        return accessPersistence.apply(activeGateway, true);
                    });
                case 'mobile.access.disable':
                    return withAuthority(() => {
                        assertOpen();
                        abortOperations();
                        void previews.clear();
                        void videos.clear();
                        return accessPersistence.apply(activeGateway, false);
                    });
                case 'mobile.device.list':
                    return { devices: registry.list() };
                case 'mobile.dashboard':
                case 'mobile.session.recent':
                case 'mobile.session.show':
                    return invokeMobileDashboardRequest(request, context.principal, domainService, {
                        currentPairedPrincipal,
                        hostDisplayName: computerName.displayName(),
                        resolveAgentEndpoint,
                    });
                case 'mobile.timeline.read':
                case 'mobile.timeline.readMessage':
                    return readAsPaired(context.principal, request.method, (principal) =>
                        invokeMobileTimelineRequest(request, principal, domainService),
                    );
                case 'mobile.changes.list':
                case 'mobile.changes.diff':
                    return readAsPaired(context.principal, request.method, (principal) =>
                        invokeMobileChangesRequest(request, principal, domainService),
                    );
                case 'mobile.agent.availability':
                    return readAsPaired(context.principal, request.method, (principal) =>
                        domainService.request('mobile.agent.availabilityInternal', {
                            projectId: request.params.projectId,
                            principal,
                        }),
                    );
                case 'mobile.agent.actions': {
                    const principal = currentPairedPrincipal(context.principal, request.method);
                    return listMobileAgentActions(request, principal, domainService, () => {
                        currentPairedPrincipal(principal, request.method);
                    });
                }
                case 'mobile.attention.list': {
                    const principal = currentPairedPrincipal(context.principal, request.method);
                    return invokeMobileAttentionRequest(request, principal, domainService, () => {
                        currentPairedPrincipal(principal, request.method);
                    });
                }
                /**
                 * Both are a one-shot control command with revocation: an Agent permission decision, or the "Always
                 * allow in this Session" revoke sharing the same grant path (issue caxri#1295).
                 */
                case 'mobile.attention.answer':
                case 'mobile.attention.autoAllowRevoke': {
                    return withAuthority(async () => {
                        assertOpen();
                        const principal = currentPairedPrincipal(context.principal, request.method);
                        return invokeMobileAttentionRequest(
                            request,
                            principal,
                            domainService,
                            () => {
                                currentPairedPrincipal(principal, request.method);
                            },
                        );
                    });
                }
                case 'mobile.agent.submit': {
                    return runRevocableOperation(
                        () => {
                            assertOpen();
                            if (!activeGateway.status().enabled)
                                throw new CaxriError('FORBIDDEN', 'Mobile access is disabled');
                            return currentPairedPrincipal(context.principal, request.method);
                        },
                        (principal, signal) =>
                            domainService.requestWithSignal(
                                'mobile.agent.submitInternal',
                                { ...request.params, principal },
                                signal,
                            ),
                        (principal, signal) => {
                            if (signal.aborted)
                                throw new CaxriError('CANCELLED', 'Mobile submission was canceled');
                            currentPairedPrincipal(principal, request.method);
                        },
                    );
                }
                case 'mobile.image.upload':
                case 'mobile.file.upload': {
                    return withAuthority(async () => {
                        assertOpen();
                        const principal = currentPairedPrincipal(context.principal, request.method);
                        return invokeMobileUploadRequest(request, principal, domainService, () => {
                            currentPairedPrincipal(principal, request.method);
                        });
                    });
                }
                case 'mobile.agentUsage.read':
                    return readAsPaired(context.principal, request.method, (principal) =>
                        readAgentUsage(domainService, principal),
                    );
                case 'mobile.pullRequest.read':
                    return readAsPaired(context.principal, request.method, (principal) =>
                        readMobilePullRequest(domainService, principal, request),
                    );
                case 'mobile.workbenchRoot.list':
                    return readAsPaired(context.principal, request.method, (principal) =>
                        listMobileWorkbenchRoots(domainService, principal, request),
                    );
                case 'mobile.workbenchRoot.select':
                    return withAuthority(async () => {
                        assertOpen();
                        const principal = currentPairedPrincipal(context.principal, request.method);
                        return selectMobileWorkbenchRoot(domainService, principal, request);
                    });
                case 'mobile.pullRequest.merge': {
                    return runRevocableOperation(
                        () => {
                            assertOpen();
                            return currentPairedPrincipal(context.principal, request.method);
                        },
                        (principal, signal) =>
                            mergeMobilePullRequest(domainService, principal, request, signal),
                        (principal) => currentPairedPrincipal(principal, request.method),
                    );
                }
                case 'mobile.terminal.takeOver':
                case 'mobile.terminal.release':
                case 'mobile.terminal.input':
                case 'mobile.terminal.scroll': {
                    const principal = currentPairedPrincipal(context.principal, request.method);
                    await terminalForPrincipal(domainService, principal, request.params.terminalId);
                    const current = currentPairedPrincipal(principal, request.method);
                    await terminalForPrincipal(domainService, current, request.params.terminalId);
                    const observer = activeGateway.terminalSubscription(
                        context,
                        request.params.subscriptionId,
                        request.params.terminalId,
                    );
                    return invokeMobileTerminalRequest(request, observer);
                }
                case 'mobile.pairing.create': {
                    return withAuthority(() => {
                        assertOpen();
                        return createMobilePairing(
                            domainService,
                            context.principal,
                            request,
                            (grant) =>
                                activeGateway.createPairing(grant.projectIds, grant.allProjects),
                        );
                    });
                }
                case 'mobile.computer.routes':
                case 'mobile.computer.rename':
                case 'mobile.connection.diagnostics':
                case 'mobile.connection.speedTest': {
                    currentPairedPrincipal(context.principal, request.method);
                    if (request.method === 'mobile.computer.routes')
                        return activeGateway.currentRoutes();
                    if (request.method === 'mobile.connection.diagnostics')
                        return activeGateway.connectionDiagnostics(context);
                    if (request.method === 'mobile.connection.speedTest')
                        return handleMobileSpeedTest(request.params);
                    return { hostDisplayName: await computerName.rename(request.params.name) };
                }
                case 'mobile.project.browse':
                case 'mobile.project.add':
                case 'mobile.project.reorder': {
                    const principal = currentPairedPrincipal(context.principal, request.method);
                    return invokeMobileProjectRequest(
                        request,
                        principal,
                        domainService,
                        registry,
                        () => currentPairedPrincipal(principal, request.method),
                    );
                }
                /**
                 * A reply takes the same authority order as an attention answer, so a revoke that lands first wins.
                 */
                case 'mobile.botInbox.list':
                case 'mobile.botInbox.reply': {
                    const invoke = () => {
                        assertOpen();
                        const principal = currentPairedPrincipal(context.principal, request.method);
                        return invokeMobileBotInboxRequest(request, principal, domainService, () =>
                            currentPairedPrincipal(principal, request.method),
                        );
                    };
                    return request.method === 'mobile.botInbox.list'
                        ? invoke()
                        : withAuthority(invoke);
                }
                case 'mobile.host.status': {
                    assertOpen();
                    currentPairedPrincipal(context.principal, request.method);
                    const status = await readHostStatus(domainService);
                    currentPairedPrincipal(context.principal, request.method);
                    return status;
                }
                case 'mobile.desktopUpdate.read':
                case 'mobile.desktopUpdate.download':
                case 'mobile.desktopUpdate.install': {
                    const invoke = async () => {
                        assertOpen();
                        currentPairedPrincipal(context.principal, request.method);
                        return invokeMobileDesktopUpdateRequest(
                            request,
                            options.desktopRouter?.(),
                            domainService,
                        );
                    };
                    // The restart takes the authority order, so a revoke that lands first wins.
                    return request.method === 'mobile.desktopUpdate.install'
                        ? withAuthority(invoke)
                        : invoke();
                }
                case 'mobile.files.write': {
                    /**
                     * Keep the bounded atomic save inside the same authority order as device revocation.
                     */
                    return withAuthority(async () => {
                        assertOpen();
                        const principal = currentPairedPrincipal(context.principal, request.method);
                        return invokeMobileFileRequest(request, principal, domainService, () => {
                            currentPairedPrincipal(principal, request.method);
                        });
                    });
                }
                case 'mobile.preview.list':
                case 'mobile.preview.open': {
                    const principal = currentPairedPrincipal(context.principal, request.method);
                    return previews.invoke(
                        request,
                        principal,
                        domainService,
                        () => activeGateway.connectionAddress(context),
                        () => currentPairedPrincipal(principal, request.method),
                    );
                }
                case 'mobile.video.read':
                case 'mobile.video.open': {
                    const principal = currentPairedPrincipal(context.principal, request.method);
                    return videos.invoke(
                        request,
                        principal,
                        domainService,
                        () => activeGateway.connectionAddress(context),
                        () => currentPairedPrincipal(principal, request.method),
                    );
                }
                case 'mobile.files.list':
                case 'mobile.files.read':
                case 'mobile.files.search': {
                    const principal = currentPairedPrincipal(context.principal, request.method);
                    return invokeMobileFileRequest(request, principal, domainService, () => {
                        currentPairedPrincipal(principal, request.method);
                    });
                }
                case 'mobile.update.check':
                case 'mobile.update.prepare': {
                    currentPairedPrincipal(context.principal, request.method);
                    return updateRequests.invoke(request, (source) =>
                        activeGateway.prepareUpdateDownload(context, source),
                    );
                }
                case 'mobile.deviceAction.targets':
                case 'mobile.deviceAction.openUrl':
                case 'mobile.deviceAction.exec':
                case 'mobile.deviceAction.complete':
                    return invokeMobileDeviceActionRequest(
                        request,
                        context,
                        registry,
                        activeGateway,
                        (method) => currentPairedPrincipal(context.principal, method),
                    );
                case 'mobile.diagnostics.reportExit':
                case 'mobile.diagnostics.reportHomeNotice': {
                    const principal = currentPairedPrincipal(context.principal, request.method);
                    return diagnosticsReports.invoke(principal.deviceId, request);
                }
                case 'mobile.panels.list':
                case 'mobile.tree.children':
                case 'mobile.tree.executeCommand': {
                    const principal = currentPairedPrincipal(context.principal, request.method);
                    return invokeMobilePanelRequest(
                        request,
                        principal,
                        domainService,
                        getExtensionService?.(),
                        () => currentPairedPrincipal(principal, request.method),
                        forwardOperation,
                    );
                }
                default:
                    return assertNever(request, 'Mobile control method is not implemented');
            }
        },
        invokeDesktopOperation: (request) =>
            withAuthority(async () => {
                assertOpen();
                const { deviceId, expectedGeneration } = request.params;
                const revocation = requiredGateway(gateway).revoke(deviceId, expectedGeneration);
                abortOperations({ deviceId, generation: expectedGeneration });
                return revocation;
            }),
        hasAttentionRecipient: (projectId) => gateway?.hasAttentionRecipient(projectId) ?? false,
        watchesExtensionViews: (sessionId) => gateway?.watchesExtensionViews(sessionId) ?? false,
        validatePairedDeviceRequest: async (request, context, domainService) => {
            currentPairedPrincipal(context.principal, request.method);
            if (request.method === 'terminal.preview') {
                await terminalForPrincipal(
                    domainService,
                    context.principal,
                    request.params.terminalId,
                );
                return;
            }
            await sessionForPrincipal(domainService, context.principal, request.params.sessionId);
        },
    };
};
