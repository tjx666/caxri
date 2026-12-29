import { join } from 'node:path';
import process from 'node:process';

import { chatStateStore } from './agent-chat';
import type { AgentDelegationService } from './agent-delegation';
import { createDelegationCallerWaitCounts } from './agent-delegation';
import { createAgentLifecycleFanOut } from './agent-lifecycle-fan-out';
import { createAgentCommandRuntime, createAgentRuntime } from './agent-runtime';
import { AgentSecretService, createAgentSecretHandlers } from './agent-secrets';
import {
    createAgentSessionSendHandler,
    createAgentSessionTranscriptHandler,
} from './agent-session';
import { AgentAttentionRequests, CompactionReadiness, createLongPasteService } from './agents';
import { createAppHandlers } from './app-handlers';
import { createBenchmarkService } from './benchmark-service-creation';
import { createBestEffortTeardown } from './best-effort-teardown';
import { botHostOptions, BotTerminalHooks, createBotServices } from './bot';
import { createBugReportDeliveryHandler } from './bug-report-delivery';
import { createAgentChatService } from './chat-service-creation';
import { createChatTerminalCreator } from './chat-terminal-creation';
import { createClaudeWindowService } from './claude-window-service-creation';
import { createDeletionHandlers } from './deletion-handlers';
import { DiagnosticsService } from './diagnostics';
import type { DomainDependencies, DomainHandlers, DomainServices } from './domain-services';
import { createGitReviewHandlers, GitReviewCommentStore } from './git-review';
import { createIntrospectionServices } from './introspection';
import { createSessionMaintenanceServices } from './maintenance-services-creation';
import { createMobileDomainHandlers, MobileTerminalMutationQueue } from './mobile';
import { createOrderingHandlers } from './ordering-handlers';
import { createSessionHandlers } from './parking-handlers';
import {
    createProjectFolderBrowser,
    createProjectHidingHandlers,
    ProjectRootResolver,
    resolveOwnerProjectRoot,
} from './project';
import { createDomainTerminalManager } from './pty-manager-creation';
import { PullRequestSettlementWiring } from './pull-request';
import { createRestoreServices } from './restore-services-creation';
import { createRootServices } from './root-services';
import { createServiceHandlers } from './service-handlers';
import {
    createSessionAgentRuntimeHandlers,
    createSessionCreationHandlers,
    createSessionCreator,
    createSessionMarkReadHandler,
    createSessionRuntimeForgetter,
    createSessionSelectionHandlers,
} from './session';
import { startDomainBackgroundWork } from './start-domain-background-work';
import { createStatusServices } from './status-service-creation';
import type { TerminalSupervisionState } from './supervision-services-creation';
import { createTerminalSupervision } from './supervision-services-creation';
import {
    createRelaunchHandlers,
    createTerminalCreation,
    createTerminalInputHandlers,
    createTerminalLifecycleHandlers,
    createTerminalMoveHandler,
    terminalDirectoryIdentity,
    TerminalRestoreSupervisor,
} from './terminal';
import { SystemAppearance } from './theme';
import { pushUsageGuardToPtyTerminals } from './usage';
import { createPresenceEffects, WindowPresence } from './window-presence';
import { createWindowStateHandlers } from './window-state-handlers';
import {
    createLiveTerminalRecord,
    createWorkbenchRootHandlers,
    createWorkbenchSnapshots,
    validateWorkbenchRequestContext,
} from './workbench';

/**
 * The single top-level composition: it only orders dependencies and fixes the close order (the database closes last).
 * Each service slice owns its own lifecycle in its module, for example `status-service-creation.ts`.
 */
export async function createDomainServices(
    dependencies: DomainDependencies,
): Promise<DomainServices> {
    const { logger, send, userDataPath } = dependencies;
    const startedAt = dependencies.startedAt ?? Date.now();
    const pid = dependencies.pid ?? process.pid;
    const {
        acknowledgeFileMutation,
        archivedWorktrees,
        configuration,
        database,
        externalStatus,
        files,
        git,
        sendFullStateChange,
        sessionContext,
        timeline,
        transcripts,
        watchHub,
        workbenchRoots,
    } = await createRootServices(dependencies);
    const presence = new WindowPresence();
    const attentionRequests = new AgentAttentionRequests();
    const suspensionState: TerminalSupervisionState = {};
    const delegationState: { service?: AgentDelegationService } = {};
    const botHooks = new BotTerminalHooks(database, logger);
    const delegationWaits = createDelegationCallerWaitCounts(database, send);
    const settlementWiring = new PullRequestSettlementWiring(botHooks.sessionActivityChanged);
    const compactionReadiness = new CompactionReadiness();
    const agentRuntime = await createAgentRuntime({
        attentionRequests,
        configuration,
        database,
        dependencies,
        logger,
        classifyChatAttention: (signal) =>
            delegationState.service?.approvals.classify(signal) ?? 'alert',
        ...createAgentLifecycleFanOut({
            botHooks,
            compactionReadiness,
            delegationState,
            settlementWiring,
            suspensionState,
        }),
        send,
        userDataPath,
        watchHub,
        workbenchRoots,
    });
    const {
        agentEnvironment,
        agentHooks,
        agentLaunchSettings,
        agentThroughput,
        coordinator,
        dispatchState,
        sessionRenames,
    } = agentRuntime;
    pushUsageGuardToPtyTerminals({ guards: agentRuntime.usageGuards, database, send });
    const mobileTerminalMutations = new MobileTerminalMutationQueue();
    const systemAppearance = new SystemAppearance(configuration);
    const terminals = await createDomainTerminalManager({
        agentRuntime,
        botHooks,
        compactionReadiness,
        configuration,
        database,
        delegationState,
        dependencies,
        logger,
        send,
        suspensionState,
        systemAppearance,
        workbenchRoots,
    });
    const longPastes = await createLongPasteService({
        userDataPath,
        database,
        settings: () => configuration.getSettings().value,
        agentLaunchId: (terminalId) => terminals.agentLaunchId(terminalId),
    });
    const unsubscribeTerminalSettings = systemAppearance.onChange(() =>
        terminals.reconcileOutputRecoverySettings(),
    );
    const { agentChat, createHandlers: createAgentChatDomainHandlers } = createAgentChatService({
        agentRuntime,
        botHooks,
        browserOpenState: suspensionState,
        configuration,
        database,
        delegationState,
        dependencies,
        logger,
        onObservationLeaseReady: () => suspensionState.service?.requestSweep(),
        send,
    });
    const providerServiceOptions = { agentRuntime, database, dependencies, logger, send };
    const benchmark = createBenchmarkService(providerServiceOptions);
    const claudeWindows = createClaudeWindowService(providerServiceOptions);
    const agentSecrets = new AgentSecretService({ database, logger, send, userDataPath });
    const terminalRestores = new TerminalRestoreSupervisor();
    const terminalSupervision = createTerminalSupervision({
        agentChat,
        configuration,
        coordinator,
        database,
        delegationState,
        dependencies,
        presence,
        settlementWiring,
        suspensionState,
        terminals,
        transcripts,
        watchHub,
    });
    const { terminalSuspension } = terminalSupervision;
    const statusServices = createStatusServices({
        configuration,
        database,
        externalStatus,
        files,
        git,
        logger,
        primaryVisibleSessionId: () => presence.primaryVisibleSessionId(),
        send,
        sessionContext,
        visibleSessionIds: () => presence.visibleSessionIds(),
        workbenchRoots,
    });
    const { projectStatus, vercel } = statusServices;
    const countRunning = (sessionId?: string): number =>
        terminals.runningCount(sessionId) +
        agentChat.liveCount(sessionId) +
        (sessionId === undefined ? benchmark.service.liveCount() : 0);
    const diagnostics = new DiagnosticsService(
        database,
        logger,
        () => configuration.getSettings().value,
        () => countRunning(),
        startedAt,
        () => watchHub.snapshot(),
    );
    const liveTerminalRecord = createLiveTerminalRecord(
        coordinator,
        terminals,
        chatStateStore(database).subagents,
        { waitingAt: (id) => agentChat.states.usageLimitWaits?.waitingAt(id) },
        agentRuntime.usageGuards,
        delegationWaits.addedTo(agentChat.states.backgroundTasks),
        agentChat.states.onePasswordRequests,
    );
    const introspection = createIntrospectionServices(
        database,
        logger,
        presence,
        liveTerminalRecord,
        terminalSupervision.keychainBlockedSessionIds,
    );
    const reviewComments = new GitReviewCommentStore(send);
    const forgetSessionRuntime = createSessionRuntimeForgetter({
        agentChat,
        agentRuntime,
        reviewComments,
        settlementWiring,
        terminalRestores,
        terminals,
        terminalSuspension,
        transcripts,
    });
    const evictSessionCaches = (sessionIds: readonly string[]): void => {
        git.evictSessions(sessionIds);
        projectStatus.evictSessions(sessionIds);
        sessionContext.evictSessions(sessionIds);
    };
    const snapshots = createWorkbenchSnapshots({
        automaticNamingNotices: () => agentRuntime.automaticNaming.automaticNamingNotices(),
        configuration,
        database,
        logger,
        liveTerminalRecord,
        subagentSummaries: () => chatStateStore(database).subagents.listUnarchivedByTerminal(),
    });
    const { createAndStartTerminal, newTerminalWorkingDirectory, terminalWorkingDirectory } =
        createTerminalCreation({ configuration, coordinator, database, terminals });
    const createChatTerminal = createChatTerminalCreator({
        agentChat,
        database,
        newTerminalWorkingDirectory,
    });
    const restorerOptions = {
        agentEnvironment,
        coordinator,
        database,
        logger,
        send,
        terminalDirectoryIdentity,
        terminals,
        userDataPath,
        visibleGridWaitMs: dependencies.terminalRestoreGridWaitMs,
    };
    const {
        botRestores,
        restoreBotTerminals,
        restoreInterruptedTerminalsInBackground,
        watchSessionInBackground,
    } = createRestoreServices({
        agentChat,
        files,
        git,
        restorerOptions,
        terminalRestores,
        terminalSuspension,
    });
    const presenceEffects = createPresenceEffects({
        coordinator,
        database,
        presence,
        projectStatus,
        restoreInterruptedTerminalsInBackground,
        sendFullStateChange,
        terminalSuspension,
        watchSessionInBackground,
    });
    /**
     * The Session parking slice has no lifecycle of its own; its handlers (project hiding, archive and detach,
     * terminate all) are registered together below.
     */
    const sessionParking = {
        agentChat,
        archivedWorktrees,
        botRestores,
        database,
        evictSessions: evictSessionCaches,
        mobileTerminalMutations,
        restoreSelection: presenceEffects.restoreWindowSelections,
        sendFullStateChange,
        terminalRestores,
        terminalSuspension,
    };
    const createSessionForProject = createSessionCreator({
        coordinator,
        database,
        noteWindowViewing: presenceEffects.noteWindowViewing,
        send,
        startChat: (terminalId) => agentChat.read(terminalId),
        terminalSuspension,
        terminalWorkingDirectory,
        terminals,
    });
    const approvalRoots = new ProjectRootResolver(database);
    const terminalLifecycle = createTerminalLifecycleHandlers({
        agentChat,
        coordinator,
        createAndStartTerminal,
        createChatTerminal,
        database,
        mobileTerminalMutations,
        send,
        terminals,
        transcripts,
    });
    const agentCommands = createAgentCommandRuntime({
        closeFailedChat: terminalLifecycle.closeFailedChat,
        agentChat,
        usageGuards: agentRuntime.usageGuards,
        logger,
        settings: () => configuration.getSettings().value,
        database,
        coordinator,
        emit: send,
        endpoints: dependencies.agentEndpoints,
        launchSettings: agentLaunchSettings,
        pullRequests: settlementWiring,
        readTopology: (path) => git.worktreeTopology(path),
        terminalDirectoryIdentity,
        terminalWorkingDirectory,
        terminals,
        userDataPath,
        agentEnvironment,
        onDelegationReceiptChanged: (receipt, previous) => {
            botHooks.receiptChanged(receipt, previous);
            delegationWaits.receiptChanged(receipt);
        },
        delegationWaits,
        approvals: {
            raiseAttention: agentRuntime.raiseChatAttention,
            resolveWorkspacePath: (sessionId, path) =>
                approvalRoots.resolveSessionPath(sessionId, path, true),
            subscribeSettings: (listener) => configuration.subscribeSettings(() => listener()),
        },
    });
    dispatchState.service = agentCommands.dispatchService;
    delegationState.service = agentCommands.delegationService;
    const { inbox: botInbox, handovers: botHandovers } = createBotServices({
        agentChat,
        coordinator,
        database,
        environment: agentEnvironment,
        github: externalStatus.github,
        hooks: botHooks,
        ignoredChecks: () => configuration.getSettings().value['projectStatus.ignoredChecks'],
        logger,
        readTopology: (path) => git.worktreeTopology(path),
        resolveProjectRoot: resolveOwnerProjectRoot,
        run: externalStatus.run,
        send,
        sendFullStateChange: () => sendFullStateChange('session.create'),
        terminals,
        workingDirectory: userDataPath,
    });
    const sessionMaintenance = createSessionMaintenanceServices({
        agentChat,
        compactionReadiness,
        parking: sessionParking,
        restorerOptions,
        terminalSuspension,
    });
    let isClosed = false;
    const close: DomainServices['close'] = async (runStep = (_step, action) => action()) => {
        if (isClosed) return;
        isClosed = true;
        presenceEffects.unsubscribe();
        sessionMaintenance.close();
        statusServices.dispose();
        settlementWiring.dispose();
        terminalRestores.close();
        botRestores.close();
        botInbox.close();
        const { attempt, closeEach, rethrow } = createBestEffortTeardown();
        await attempt(
            () => agentChat.shutdown(),
            () => benchmark.service.shutdown(),
            () => claudeWindows.service.shutdown(),
        );
        await closeEach(agentSecrets, terminalSupervision, coordinator, longPastes);
        await attempt(unsubscribeTerminalSettings);
        await attempt(() => runStep('terminals', () => terminals.shutdown('orderly')));
        await closeEach(agentCommands.dispatchService, agentCommands.delegationService);
        await attempt(() => Promise.all([archivedWorktrees.close(), workbenchRoots.close()]));
        await attempt(
            () => agentRuntime.close(),
            () => dependencies.agentEndpoints?.close(),
        );
        await closeEach(files, configuration, git, sessionContext, transcripts, watchHub, database);
        rethrow();
    };
    const terminalInputs = createTerminalInputHandlers({ coordinator, database, send, terminals });
    const terminalInput = terminalInputs['terminal.input'];
    const relaunchHandlers = createRelaunchHandlers({
        ...restorerOptions,
        agentChat,
        mobileTerminalMutations,
    });
    const handlers: DomainHandlers = {
        ...sessionMaintenance.handlers,
        ...agentCommands.handlers,
        ...createAppHandlers({ countRunning, database, pid, presence, snapshots, startedAt }),
        ...createAgentChatDomainHandlers({
            createSessionForProject,
            isRequestHeld: (terminalId, requestId) =>
                delegationState.service?.approvals.isHeld(terminalId, requestId) === true,
        }),
        ...benchmark.handlers,
        ...claudeWindows.handlers,
        ...createAgentSecretHandlers(agentSecrets),
        ...createWindowStateHandlers(database, systemAppearance),
        ...presenceEffects.handlers,
        ...createWorkbenchRootHandlers(workbenchRoots),
        ...createTerminalMoveHandler({
            coordinator,
            database,
            send,
            terminals,
            mobileTerminalMutations,
            noteWindowViewing: presenceEffects.noteWindowViewing,
        }),
        'bugReport.context': () => diagnostics.reportContext(),
        ...createBugReportDeliveryHandler({ agentChat, database, terminals }),
        ...createAgentSessionSendHandler({ agentChat, database, terminals }),
        ...createAgentSessionTranscriptHandler({
            database,
            snapshot: (terminalId) => agentChat.delegation.snapshot(terminalId),
            logger,
        }),
        'project.list': () => ({ view: 'desktop', projects: database.listVisibleProjects() }),
        'project.queryForPrincipal': ({ principal, query }) =>
            introspection.records.project(query, principal),
        ...createOrderingHandlers({ database, sendFullStateChange }),
        ...createProjectHidingHandlers({ ...sessionParking, bootstrapState: snapshots.bootstrap }),
        ...createSessionHandlers(database, sessionParking, sessionRenames),
        ...createProjectFolderBrowser(),
        ...createSessionCreationHandlers(database, createSessionForProject),
        ...createMobileDomainHandlers({
            agentChat,
            autoAllow: agentRuntime,
            attentionRequests,
            imageDirectory: join(userDataPath, 'mobile-attachments'),
            fileDirectory: join(userDataPath, 'mobile-files'),
            configuration,
            database,
            emit: send,
            endpoints: dependencies.agentEndpoints,
            files,
            git,
            queue: mobileTerminalMutations,
            terminals,
            timeline,
            transcripts,
        }),
        ...createSessionSelectionHandlers({
            agentChat,
            coordinator,
            database,
            isSessionObservedVisible: presenceEffects.isSessionObservedVisible,
            logger,
            mobileTerminalMutations,
            noteWindowViewing: presenceEffects.noteWindowViewing,
            restoreInterruptedTerminalsInBackground,
            send,
            sendFullStateChange,
            terminalSuspension,
            workbenchRoots,
        }),
        ...createSessionMarkReadHandler(database, send),
        ...createSessionAgentRuntimeHandlers(agentRuntime),
        ...createDeletionHandlers({
            database,
            delegations: agentCommands.delegationService,
            mobileTerminalMutations,
            bootstrapState: snapshots.bootstrap,
            forgetSessionRuntime,
            isUntouchedChat: (terminalId) => agentChat.states.isUntouched(terminalId),
            evictSessions: evictSessionCaches,
            projectDeleted: (ids) => workbenchRoots.projectDeleted(ids),
            projectMetadataDeleted: () => {
                void agentSecrets.pruneDeletedProjects();
            },
            restoreSelection: presenceEffects.restoreWindowSelections,
            send,
        }),
        'session.queryForPrincipal': ({ principal, query }) =>
            introspection.records.session(query, principal),
        'session.workSummary': () => introspection.records.workSummary(),
        ...terminalInputs,
        ...terminalLifecycle.handlers,
        ...relaunchHandlers,
        ...terminalSupervision.handlers,
        'terminal.queryForPrincipal': ({ principal, query }) =>
            introspection.records.terminal(query, principal),
        ...createServiceHandlers({
            acknowledgeFileMutation,
            archivedWorktrees,
            agentChat,
            agentEnvironment,
            agentThroughput,
            agentHooks,
            agentRuntime,
            bot: botHostOptions({
                agentChat,
                agentEnvironment,
                coordinator,
                database,
                createAndStartTerminal,
                logger,
                onStopped: () => botHooks.notifier?.onStopped(),
                restartTerminal: relaunchHandlers['terminal.restart'],
                restores: botRestores,
                restoreTerminals: restoreBotTerminals,
                scopedWorkbench: snapshots.bot,
                send,
                sendFullStateChange: () => sendFullStateChange('session.create'),
                terminals,
            }),
            botHandovers,
            botInbox,
            configuration,
            database,
            emit: send,
            diagnostics,
            externalStatus,
            files,
            git,
            introspection,
            longPastes,
            logger,
            projectStatus,
            sessionContext,
            settlementWiring,
            archiveSession: (sessionId) => handlers['session.archive']({ sessionId }),
            terminals,
            timeline,
            transcripts,
            userDataPath,
            vercel,
        }),
        ...createGitReviewHandlers({
            agentChat,
            database,
            git,
            longPastes,
            send,
            store: reviewComments,
            terminalInput,
            terminals,
        }),
    };
    startDomainBackgroundWork(agentCommands, watchHub, terminalSupervision, sessionMaintenance);
    // No presence exists until Desktop Main reports its windows, so nothing is watched, polled, or restored here:
    // `observeVisibleSessions` does that for the Sessions the first reports show. The one exception is what Restart to
    // Update stopped moments ago, which `QuitRestore.restoreAfterUpdate` relaunches whether or not it is visible.
    return {
        handlers,
        close,
        onActiveContextChanged: (listener) => presence.onCurrentChange(listener),
        onConnectionClosed: (connectionId) => presence.dropConnection(connectionId),
        visibleSessionIds: () => (presence.isSettled() ? presence.visibleSessionIds() : undefined),
        credentials: database.credentials,
        protocolRecovery: database.protocolState,
        validateRequestContext: (context) => validateWorkbenchRequestContext(database, context),
    };
}
