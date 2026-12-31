import { useRef, useState } from 'react';

import type { AgentChatSnapshot } from '@caxri/protocol';
import { agentChatModelLabel } from '@caxri/protocol';
import { ChevronDown, Workflow, Zap } from 'lucide-react';

import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui/popover';
import { Spinner } from '../../../components/ui/spinner';
import { Tooltip } from '../../../components/ui/tooltip';
import { useTranslation } from '../../../i18n';
import { useCommandShortcut } from '../../../lib/keybindings';
import { useAgentChatComposerMenu } from '../hooks/use-agent-chat-composer-command';
import { AgentChatEffortPanel } from './agent-chat-effort-panel';
import { AgentChatModelList } from './agent-chat-model-list';
import type { AgentChatModelPickerView } from './agent-chat-model-selection';
import {
    agentChatMenuModel,
    agentChatModelTriggerText,
    agentChatPickerOpeningView,
    isAgentChatFastOffered,
} from './agent-chat-model-selection';
import { useAgentChatModelSelection } from './use-agent-chat-model-selection';

/**
 * The control holding the current choice: the effort slider's thumb input, or the checked model row. A command-opened
 * picker starts there, so arrows adjust the choice at once. Base UI's default first tabbable is the Fast toggle, whose
 * focus-opened tooltip would swallow the first Escape.
 */
const CURRENT_CHOICE_SELECTOR = 'input[type="range"], [role="radio"][aria-checked="true"]';

const LABEL_CLASS_NAME = 'flex min-w-0 items-center gap-1 text-[12px] leading-4 text-muted';

/**
 * The model and reasoning effort the next turn uses, and the picker that switches them, after the Codex app's: a pill
 * beside the input opens an effort panel (`AgentChatEffortPanel`) whose model name flips the same popover to the model
 * list (`AgentChatModelList`); choosing a model flips back so its efforts show right away. A model with neither efforts
 * nor a mode toggle opens straight on the list, and choosing from it closes the picker. The pill keeps reading the
 * current choice while the picker is open: swapping in a `Choose effort` caption (the Codex app's) resized the pill
 * under the pointer and moved the popover's anchor.
 *
 * The choice shows at once with a spinner beside it until the snapshot confirms it (`AgentChatPendingSelection`), and
 * reverts with a toast naming what failed. A provider that listed no models shows the model it reported as plain text.
 * The model name reads in the foreground color and the effort stays muted beside it. Before Claude Code names its
 * model, the picker checks the provider's `default` row and offers its efforts, matching the trigger's "Default"
 * (`agentChatMenuModel`).
 *
 * Fast mode and Claude Code's ultracode are toggles in the panel's header rather than effort stops: ultracode follows
 * Claude Code's own `/effort` picker since 2.1.284, and Fast mode is a separate speed tier at any effort, as Codex's
 * `/fast` and Claude Code's `/fast` keep it. Each appears only while the provider offers it for the current model, and
 * an active one leads the trigger as its icon, as the Codex app's Fast bolt does.
 *
 * `agentChat.changeModel` opens it from the keyboard while the provider lists models, and its tooltip names that
 * shortcut.
 */
export function AgentChatModelMenu({
    snapshot: reported,
    terminalId,
}: {
    snapshot:
        | Pick<
              AgentChatSnapshot,
              'customChoice' | 'effort' | 'fast' | 'model' | 'models' | 'ultracode'
          >
        | undefined;
    terminalId: string;
}) {
    const { t } = useTranslation();
    const [view, setView] = useState<AgentChatModelPickerView>('effort');
    const { configure, isPending, reset, snapshot } = useAgentChatModelSelection(
        reported,
        terminalId,
    );
    const label = agentChatModelLabel(snapshot);
    const showOpeningView = (): void => {
        if (!snapshot) return;
        const model = agentChatMenuModel(snapshot);
        const hasModes =
            isAgentChatFastOffered(snapshot, model) || snapshot.ultracode !== undefined;
        setView(agentChatPickerOpeningView(model, hasModes));
    };
    const popup = useRef<HTMLDivElement>(null);
    const { finalFocus, isOpen, isOpenedByCommand, setOpen } = useAgentChatComposerMenu(
        terminalId,
        'changeModel',
        Boolean(label) && (snapshot?.models?.length ?? 0) > 0,
        showOpeningView,
    );
    const shortcut = useCommandShortcut('agentChat.changeModel');
    if (!label) return null;
    const { modelName, effortName, ariaLabel } = agentChatModelTriggerText(t, snapshot, label);
    const text = (
        <ModelTriggerText
            effortName={effortName}
            isFast={snapshot?.fast === true}
            isUltracode={snapshot?.ultracode === true}
            modelName={modelName}
        />
    );
    const models = snapshot?.models;
    if (!models || models.length === 0) return <span className={LABEL_CLASS_NAME}>{text}</span>;
    const current = agentChatMenuModel(snapshot);
    const fast = isAgentChatFastOffered(snapshot, current)
        ? {
              description: current?.fast?.description ?? t('agentChat.model.fastDescription'),
              isOn: snapshot.fast === true,
          }
        : undefined;
    const ultracode =
        snapshot.ultracode === undefined
            ? undefined
            : { description: t('agentChat.model.ultracodeDescription'), isOn: snapshot.ultracode };
    /**
     * Returns from the model list to the effort panel. The focused model row unmounts with the list, so focus moves to
     * the panel's current choice (the slider, else its first button) once it renders, or it would fall to the body.
     */
    const backToEffort = (): void => {
        setView('effort');
        requestAnimationFrame(() => {
            const panel = popup.current;
            (
                panel?.querySelector<HTMLElement>(CURRENT_CHOICE_SELECTOR) ??
                panel?.querySelector<HTMLElement>('button')
            )?.focus();
        });
    };
    return (
        <Popover
            open={isOpen}
            onOpenChange={(open) => {
                setOpen(open);
                if (open) showOpeningView();
            }}
        >
            <Tooltip content={t('agentChat.model.chooseModel')} shortcut={shortcut}>
                <PopoverTrigger
                    aria-label={ariaLabel}
                    className={`${LABEL_CLASS_NAME} h-7 shrink cursor-pointer rounded-full border-0 bg-transparent px-2.5 transition-colors hover:bg-elevated hover:text-foreground focus-visible:outline focus-visible:outline-accent data-popup-open:bg-elevated`}
                >
                    {text}
                    {isPending ? (
                        <Spinner
                            aria-label={t('agentChat.model.switching')}
                            className="size-3 shrink-0"
                        />
                    ) : (
                        <ChevronDown className="size-3 shrink-0" />
                    )}
                </PopoverTrigger>
            </Tooltip>
            <PopoverContent
                align="end"
                className="w-72"
                finalFocus={finalFocus}
                initialFocus={() =>
                    (isOpenedByCommand()
                        ? popup.current?.querySelector<HTMLElement>(CURRENT_CHOICE_SELECTOR)
                        : undefined) ?? true
                }
                ref={popup}
                side="top"
                sideOffset={6}
            >
                {view === 'effort' ? (
                    <AgentChatEffortPanel
                        configure={configure}
                        effort={snapshot.effort}
                        fast={fast}
                        isCustom={snapshot.customChoice === true}
                        model={current}
                        modelName={modelName}
                        ultracode={ultracode}
                        onChooseModel={() => setView('models')}
                        onReset={reset}
                    />
                ) : (
                    <AgentChatModelList
                        currentId={current?.id}
                        models={models}
                        terminalId={terminalId}
                        onBack={
                            agentChatPickerOpeningView(
                                current,
                                ultracode !== undefined || fast !== undefined,
                            ) === 'effort'
                                ? backToEffort
                                : undefined
                        }
                        onChoose={(id) => {
                            if (id !== current?.id) configure({ model: id });
                            const next = models.find((model) => model.id === id);
                            const nextView = agentChatPickerOpeningView(
                                next,
                                ultracode !== undefined || next?.fast !== undefined,
                            );
                            if (nextView === 'effort') setView('effort');
                            else setOpen(false);
                        }}
                    />
                )}
            </PopoverContent>
        </Popover>
    );
}

/**
 * The trigger's reading of the current choice: an active mode's icon first, then the model name in the foreground color
 * and the effort muted beside it.
 */
function ModelTriggerText({
    effortName,
    isFast,
    isUltracode,
    modelName,
}: {
    effortName: string | undefined;
    isFast: boolean;
    isUltracode: boolean;
    modelName: string;
}) {
    return (
        <>
            {isFast && <Zap aria-hidden className="size-3 shrink-0 fill-current text-foreground" />}
            {isUltracode && <Workflow aria-hidden className="size-3 shrink-0 text-foreground" />}
            <span className="truncate text-foreground">{modelName}</span>
            {effortName && <span className="shrink-0">{effortName}</span>}
        </>
    );
}
