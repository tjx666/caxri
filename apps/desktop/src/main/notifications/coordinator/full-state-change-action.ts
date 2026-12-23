import type { FullStateChangeReason } from '@caxri/protocol';

/**
 * How each full `state.changed` event affects agent notifications. Exhaustive over `FullStateChangeReason` so any new
 * reason forces an explicit choice instead of silently triggering a full `app.bootstrap` reload on every switch.
 */
export const FULL_STATE_CHANGE_ACTION: Record<
    FullStateChangeReason,
    'reconcile' | 'visibility' | 'ignore'
> = {
    'project.create': 'reconcile',
    'project.delete': 'reconcile',
    'project.import': 'reconcile',
    'project.hide': 'reconcile',
    'project.reorder': 'ignore',
    'project.repositoryKeys': 'ignore',
    'project.runningOrder': 'ignore',
    'project.setIcon': 'ignore',
    'project.setChatDefault': 'ignore',
    'session.create': 'reconcile',
    'session.select': 'visibility',
    'session.archive': 'reconcile',
    'session.reorder': 'ignore',
    'session.reorderPinned': 'ignore',
    'session.setPinned': 'ignore',
    'session.unarchive': 'reconcile',
    'session.detach': 'reconcile',
    'session.resume': 'reconcile',
    'session.delete': 'reconcile',
    'session.workbenchRoot': 'ignore',
    'terminal.create': 'reconcile',
    'terminal.close': 'reconcile',
    'terminal.moveToNewSession': 'reconcile',
    'unknown': 'reconcile',
    'window.openSessions': 'visibility',
};
