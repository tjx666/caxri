import { FOCUS_RING_CLASS_NAME } from '../../components/ui/button';

/**
 * The link-style button every inline delegation action shares (Retry, Cancel retry, Sign in, Enable hooks, Retry with
 * an Agent). Vertical padding with a matching negative margin grows the hit area without moving the row's layout.
 */
export const DELEGATION_LINK_CLASS_NAME = `-my-1 cursor-pointer border-0 bg-transparent px-0 py-1 text-left text-[12px] text-accent underline-offset-2 hover:underline rounded-sm ${FOCUS_RING_CLASS_NAME} disabled:cursor-not-allowed disabled:opacity-45`;
