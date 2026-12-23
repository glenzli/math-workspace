import { readerLabel, readerText, readerAttribute, readerTemporaryLabel, readerWords } from './reader-ui-labels';
import type { ReaderFormula } from './formal-renderer';
import { copyReaderText } from './reader-clipboard';
import { readerIcon, type ReaderIconName } from './reader-icons';
import { closestReaderElement, positionReaderPopover } from './reader-popover';
import type { ReaderReferenceLocation } from './reader-references';
import { selectedReaderMarkdown } from './reader-references';

export interface ReaderDefinitionMatch {
    index: number;
    title: string;
    aliases?: string[];
    filePath: string;
    line: number;
}

export interface ReaderSourceActionLabels {
    copyLatex: string;
    copySelectedMarkdown: string;
    copySourceLines: string;
    lookupDefinition: string;
    locate: string;
    copied: string;
    noDefinitions: string;
    refineDefinitionQuery: string;
    reference: string;
    failed: string;
    referenceUnavailable: string;
    temporaryDiscussion?: string;
    seminar?: string;
    adaptFormula?: string;
    restoreFormula?: string;
    adaptingFormula?: string;
    comparePrevious?: string;
    draftSource?: string;
}

export interface ReaderSourceActionsHost {
    getDefinitions(query: string): ReaderDefinitionMatch[];
    fetchDefinition(index: number): Promise<any>;
    renderDefinition(definition: any): string;
    locateDefinition(definition: ReaderDefinitionMatch): void;
    canReference(): boolean;
    reference(location: ReaderReferenceLocation, markdown?: string): Promise<void>;
    canTemporaryDiscussion?(): boolean;
    temporaryDiscussion?(location: ReaderReferenceLocation, markdown?: string): Promise<void>;
    canSeminar?(): boolean;
    seminar?(location: ReaderReferenceLocation, markdown?: string): Promise<void>;
    canAdaptFormula?(formula: ReaderFormula): boolean;
    isFormulaAdapted?(formula: ReaderFormula): boolean;
    toggleFormulaLayout?(formula: ReaderFormula): Promise<void>;
    canCompare?(location: ReaderReferenceLocation): boolean;
    compare?(location: ReaderReferenceLocation, trigger: HTMLElement): void | Promise<void>;
    rememberDraftSource?(location: ReaderReferenceLocation): void;
    labels(): ReaderSourceActionLabels;
}

interface SourceDocument {
    filePath: string;
    source: string;
    formulas: ReaderFormula[];
}

function isMeaningfulDefinitionQuery(value: string): boolean {
    const compact = value.replace(/\s+/g, '');
    const cjkCount = Array.from(compact).filter(character => /[\u3400-\u9fff]/.test(character)).length;
    if (cjkCount >= 2) return true;
    return /[A-Za-z0-9]/.test(compact) && compact.length >= 3;
}

function selectionRect(selection: Selection): DOMRect | undefined {
    if (selection.rangeCount === 0) return undefined;
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    return rect.width || rect.height ? rect : undefined;
}

export class ReaderSourceActions {
    private article: HTMLElement | undefined;
    private sourceDocument: SourceDocument | undefined;
    private popover: HTMLElement | undefined;
    private selectionTimer: number | undefined;
    private definitionRequestId = 0;
    private formulaReturnFocus: HTMLElement | undefined;
    private comparisonActions?: { actions: HTMLElement; location: ReaderReferenceLocation; sourceDocument: SourceDocument; rect: DOMRect; button?: HTMLButtonElement };
    private readonly copiedLabels = new WeakMap<HTMLButtonElement, { timer: number; restore(): void }>();
    private readonly onPointerDown = (event: PointerEvent) => {
        const target = event.target as Node | null;
        if (this.article?.contains(target) || this.popover?.contains(target)) return;
        this.dismiss();
    };
    private readonly onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
            const returnFocus = this.formulaReturnFocus;
            this.dismiss();
            if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
        }
    };
    private readonly onResize = () => this.dismiss();
    private readonly onScroll = (event: Event) => {
        if (this.popover?.contains(event.target as Node | null)) return;
        this.dismiss();
    };
    private readonly onMouseUp = (event: MouseEvent) => {
        if (closestReaderElement(event.target as Node, '[data-reader-formula]')) return;
        window.setTimeout(() => this.showSelectionActions(), 0);
    };
    private readonly onSelectionChange = () => {
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed || !selection.toString().trim()) return;
        const formula = closestReaderElement(selection.anchorNode, '[data-reader-formula]');
        if (formula && this.article?.contains(formula)) {
            window.clearTimeout(this.selectionTimer);
            this.selectionTimer = window.setTimeout(() => this.showSelectionActions(), 100);
            return;
        }
        const start = closestReaderElement(selection.anchorNode, '[data-source-start-line]');
        if (!start || !this.article?.contains(start)) return;
        window.clearTimeout(this.selectionTimer);
        this.selectionTimer = window.setTimeout(() => this.showSelectionActions(), 100);
    };
    private readonly onKeyUp = (event: KeyboardEvent) => {
        const formula = closestReaderElement(event.target as Node, '[data-reader-formula]');
        if (event.key === 'Enter' && formula) {
            this.onArticleClick(event as unknown as MouseEvent);
            if (this.popover) this.formulaReturnFocus = formula;
            this.popover?.querySelector<HTMLButtonElement>('button')?.focus();
            return;
        }
        if (event.shiftKey || event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            this.showSelectionActions();
        }
    };
    private readonly onArticleClick = (event: MouseEvent) => {
        const formulaElement = closestReaderElement(event.target as Node, '[data-reader-formula]');
        if (!formulaElement?.dataset.readerFormula) return;
        const formula = this.sourceDocument?.formulas.find(item => item.id === formulaElement.dataset.readerFormula);
        if (formula) this.showFormulaActions(formula, formulaElement.getBoundingClientRect(), this.sourceRangeFor(formulaElement, formula));
    };

    constructor(private readonly host: ReaderSourceActionsHost) {
        document.addEventListener('pointerdown', this.onPointerDown, true);
        document.addEventListener('keydown', this.onKeyDown);
        document.addEventListener('selectionchange', this.onSelectionChange);
        document.addEventListener('scroll', this.onScroll, true);
        window.addEventListener('resize', this.onResize);
    }

    bind(article: HTMLElement, sourceDocument: SourceDocument): void {
        if (this.article && this.article !== article) this.unbindArticle(this.article);
        this.article = article;
        this.sourceDocument = sourceDocument;
        article.removeEventListener('mouseup', this.onMouseUp);
        article.removeEventListener('keyup', this.onKeyUp);
        article.removeEventListener('click', this.onArticleClick);
        article.addEventListener('mouseup', this.onMouseUp);
        article.addEventListener('keyup', this.onKeyUp);
        article.addEventListener('click', this.onArticleClick);
        this.dismiss();
    }

    dispose(): void {
        if (this.article) this.unbindArticle(this.article);
        document.removeEventListener('pointerdown', this.onPointerDown, true);
        document.removeEventListener('keydown', this.onKeyDown);
        document.removeEventListener('selectionchange', this.onSelectionChange);
        document.removeEventListener('scroll', this.onScroll, true);
        window.removeEventListener('resize', this.onResize);
        window.clearTimeout(this.selectionTimer);
        this.dismiss();
    }

    private unbindArticle(article: HTMLElement): void {
        article.removeEventListener('mouseup', this.onMouseUp);
        article.removeEventListener('keyup', this.onKeyUp);
        article.removeEventListener('click', this.onArticleClick);
    }

    closeSelection(): void {
        window.clearTimeout(this.selectionTimer);
        const selection = window.getSelection();
        if (selection?.anchorNode && this.article?.contains(selection.anchorNode)) selection.removeAllRanges();
        this.dismiss();
    }

    private dismiss(): void {
        this.definitionRequestId++;
        this.formulaReturnFocus = undefined;
        this.popover?.remove();
        this.popover = undefined;
        this.comparisonActions = undefined;
    }

    private selectedSource(): { text: string; markdown?: string; sourceLines: string; rect: DOMRect; startLine: number; endLine: number } | undefined {
        if (!this.article || !this.sourceDocument) return undefined;
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed || !selection.toString().trim()) return undefined;
        const start = closestReaderElement(selection.anchorNode, '[data-source-start-line]');
        const end = closestReaderElement(selection.focusNode, '[data-source-start-line]');
        if (!start || !end || !this.article.contains(start) || !this.article.contains(end)) return undefined;
        const startLine = Math.min(Number(start.dataset.sourceStartLine), Number(end.dataset.sourceStartLine));
        const endLine = Math.max(Number(start.dataset.sourceEndLine), Number(end.dataset.sourceEndLine));
        if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) return undefined;
        const sourceLines = this.sourceDocument.source.split(/\r?\n/).slice(startLine - 1, endLine).join('\n');
        const rect = selectionRect(selection);
        const text = selection.toString().trim();
        if (!sourceLines || !rect) return undefined;
        const sourceSelection = selectedReaderMarkdown(selection.getRangeAt(0), this.sourceDocument.formulas, sourceLines);
        return {
            text,
            markdown: sourceSelection ?? (sourceLines.includes(text) ? text : undefined),
            sourceLines,
            rect,
            startLine,
            endLine
        };
    }

    private showSelectionActions(): void {
        const selection = window.getSelection();
        const formula = closestReaderElement(selection?.anchorNode || null, '[data-reader-formula]');
        if (formula?.dataset.readerFormula && this.article?.contains(formula) && formula.contains(selection?.focusNode || null)) {
            const item = this.sourceDocument?.formulas.find(candidate => candidate.id === formula.dataset.readerFormula);
            const rect = selection ? selectionRect(selection) : undefined;
            if (item) {
                this.showFormulaActions(item, rect || formula.getBoundingClientRect(), this.sourceRangeFor(formula, item));
                return;
            }
        }
        const selected = this.selectedSource();
        if (!selected) {
            this.dismiss();
            return;
        }
        const labels = readerWords(() => this.host.labels());
        const definitions = isMeaningfulDefinitionQuery(selected.text)
            ? this.host.getDefinitions(selected.text)
            : [];
        this.openPopover(selected.rect, popover => {
            const actions = document.createElement('div');
            actions.className = 'reader-source-actions';
            if (selected.markdown) {
                actions.append(readerLabel(this.iconButton('copy-source', labels.copySelectedMarkdown, async button => {
                    await this.copyAndMark(button, selected.markdown as string);
                }), () => this.host.labels().copySelectedMarkdown));
            }
            actions.append(readerLabel(this.iconButton('copy-line', labels.copySourceLines, async button => {
                await this.copyAndMark(button, selected.sourceLines);
            }), () => this.host.labels().copySourceLines));
            const referenceLocation: ReaderReferenceLocation = {
                filePath: this.sourceDocument?.filePath || '',
                startLine: selected.startLine,
                endLine: selected.endLine
            };
            if (labels.draftSource && this.host.rememberDraftSource) {
                actions.append(this.iconButton('list-plus', labels.draftSource, () => {
                    this.host.rememberDraftSource?.(referenceLocation);
                    this.dismiss();
                }));
            }
            actions.append(this.referenceButton(async () => {
                await this.host.reference(referenceLocation, selected.markdown);
                this.dismiss();
            }));
            this.appendTemporaryDiscussion(actions, referenceLocation, selected.markdown);
            this.appendSeminar(actions, referenceLocation, selected.markdown);
            this.registerComparison(actions, referenceLocation, selected.rect);
            if (definitions.length > 0) {
                actions.append(readerLabel(this.iconButton('definition', labels.lookupDefinition, () => {
                    this.showDefinitionLookup(selected.text, selected.rect, definitions);
                }), () => this.host.labels().lookupDefinition));
            }
            popover.append(actions);
        }, true);
    }

    private sourceRangeFor(element: HTMLElement, formula: ReaderFormula): { startLine: number; endLine: number; sourceLines: string } | undefined {
        if (!this.article || !this.sourceDocument) return undefined;
        const sourceElement = closestReaderElement(element, '[data-source-start-line]');
        const startLine = formula.sourceStartLine || Number(sourceElement?.dataset.sourceStartLine);
        const endLine = formula.sourceEndLine || Number(sourceElement?.dataset.sourceEndLine);
        if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) return undefined;
        return {
            startLine,
            endLine,
            sourceLines: this.sourceDocument.source.split(/\r?\n/).slice(startLine - 1, endLine).join('\n')
        };
    }

    private showFormulaActions(formula: ReaderFormula, rect: DOMRect, sourceRange?: { startLine: number; endLine: number; sourceLines: string }): void {
        const labels = readerWords(() => this.host.labels());
        this.openPopover(rect, popover => {
            const actions = document.createElement('div');
            actions.className = 'reader-source-actions';
            actions.append(
                readerLabel(this.iconButton('copy', labels.copyLatex, async button => {
                    await this.copyAndMark(button, formula.latex);
                }), () => this.host.labels().copyLatex)
            );
            if (this.host.toggleFormulaLayout && (this.host.canAdaptFormula?.(formula) || this.host.isFormulaAdapted?.(formula))) {
                const sourceDocument = this.sourceDocument;
                const adapted = this.host.isFormulaAdapted?.(formula) || false;
                const label = () => this.host.isFormulaAdapted?.(formula) ? this.host.labels().restoreFormula! : this.host.labels().adaptFormula!;
                const button = this.iconButton(adapted ? 'reset' : 'fit-width', label(), async button => {
                    button.setAttribute('aria-busy', 'true');
                    button.dataset.tooltip = this.host.labels().adaptingFormula || label();
                    button.setAttribute('aria-label', button.dataset.tooltip);
                    try { await this.host.toggleFormulaLayout!(formula); }
                    finally {
                        if (this.sourceDocument === sourceDocument && this.popover?.contains(button)) {
                            const active = this.host.isFormulaAdapted?.(formula) || false;
                            button.replaceChildren(readerIcon(active ? 'reset' : 'fit-width'));
                            button.dataset.tooltip = label(); button.setAttribute('aria-label', label());
                            button.setAttribute('aria-pressed', String(active));
                            button.removeAttribute('aria-busy');
                        }
                    }
                });
                readerLabel(button, () => button.getAttribute('aria-busy') === 'true' ? this.host.labels().adaptingFormula || label() : label());
                button.setAttribute('aria-pressed', String(adapted));
                actions.append(button);
            }
            const range = sourceRange || (formula.sourceStartLine && formula.sourceEndLine
                ? { startLine: formula.sourceStartLine, endLine: formula.sourceEndLine, sourceLines: formula.source }
                : undefined);
            if (range) {
                const referenceLocation: ReaderReferenceLocation = {
                    filePath: this.sourceDocument?.filePath || '',
                    startLine: range.startLine,
                    endLine: range.endLine,
                    formulaId: formula.id
                };
                actions.append(this.referenceButton(async () => {
                    await this.host.reference(referenceLocation, formula.source);
                    this.dismiss();
                }));
                this.appendTemporaryDiscussion(actions, referenceLocation, formula.source);
                this.appendSeminar(actions, referenceLocation, formula.source);
                this.registerComparison(actions, referenceLocation, rect);
            }
            popover.append(actions);
        }, true);
    }

    private showDefinitionLookup(query: string, rect: DOMRect, matches?: ReaderDefinitionMatch[]): void {
        const labels = readerWords(() => this.host.labels());
        if (!isMeaningfulDefinitionQuery(query)) {
            this.openPopover(rect, popover => {
                const message = document.createElement('p');
                message.className = 'reader-source-message';
                readerText(message, () => this.host.labels().refineDefinitionQuery);
                popover.append(message);
            });
            return;
        }
        const results = matches || this.host.getDefinitions(query);
        if (results.length === 0) {
            this.openPopover(rect, popover => {
                const message = document.createElement('p');
                message.className = 'reader-source-message';
                readerText(message, () => this.host.labels().noDefinitions);
                popover.append(message);
            });
            return;
        }
        if (results.length === 1) {
            void this.showDefinitionDetail(results[0], rect);
            return;
        }
        this.openPopover(rect, popover => {
            const list = document.createElement('div');
            list.className = 'reader-definition-choices';
            results.slice(0, 7).forEach(match => {
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = match.title;
                button.addEventListener('click', () => void this.showDefinitionDetail(match, rect));
                list.append(button);
            });
            popover.append(list);
        });
    }

    private async showDefinitionDetail(match: ReaderDefinitionMatch, rect: DOMRect): Promise<void> {
        const requestId = ++this.definitionRequestId;
        let definition: any;
        try {
            definition = await this.host.fetchDefinition(match.index);
        } catch (_error) {
            if (requestId !== this.definitionRequestId) return;
            this.openPopover(rect, popover => {
                const message = document.createElement('p');
                message.className = 'reader-source-message';
                readerText(message, () => this.host.labels().noDefinitions);
                popover.append(message);
            });
            return;
        }
        if (requestId !== this.definitionRequestId) return;
        this.openPopover(rect, popover => {
            const header = document.createElement('header');
            header.className = 'reader-definition-header';
            const title = document.createElement('strong');
            title.className = 'reader-definition-title';
            title.textContent = definition.title || match.title;
            const content = document.createElement('div');
            content.className = 'reader-inline-definition';
            content.innerHTML = this.host.renderDefinition(definition);
            const locate = readerLabel(this.iconButton('locate', this.host.labels().locate, () => {
                this.host.locateDefinition(match);
                this.dismiss();
            }), () => this.host.labels().locate);
            header.append(title, locate);
            popover.append(header, content);
        });
    }

    private openPopover(rect: DOMRect, populate: (popover: HTMLElement) => void, compact = false): void {
        this.dismiss();
        const popover = document.createElement('section');
        popover.className = 'reader-source-popover';
        if (compact) popover.classList.add('is-actions-only');
        populate(popover);
        this.popover = popover;
        positionReaderPopover(popover, rect, { maxWidth: 460 });
        this.updateChanges();
    }

    private registerComparison(actions: HTMLElement, location: ReaderReferenceLocation, rect: DOMRect): void {
        if (this.sourceDocument) this.comparisonActions = { actions, location, sourceDocument: this.sourceDocument, rect };
    }

    updateChanges(): void {
        const entry = this.comparisonActions;
        if (!entry || !this.popover?.contains(entry.actions)) return;
        const available = entry.sourceDocument === this.sourceDocument && !!this.host.compare && !!this.host.canCompare?.(entry.location);
        if (!available) {
            if (entry.button) { entry.button.remove(); entry.button = undefined; positionReaderPopover(this.popover, entry.rect, { maxWidth: 460 }); }
            return;
        }
        if (entry.button) return;
        const label = () => this.host.labels().comparePrevious || 'Compare previous content';
        const button = readerLabel(this.iconButton('history', label(), async trigger => {
            if (entry.sourceDocument !== this.sourceDocument || !this.host.canCompare?.(entry.location)) { this.updateChanges(); return; }
            const opened = this.host.compare!(entry.location, trigger);
            this.dismiss(); await opened;
        }), label);
        button.dataset.changePreview = 'true'; button.setAttribute('aria-haspopup', 'dialog');
        button.setAttribute('aria-controls', 'reader-change-preview'); button.setAttribute('aria-expanded', 'false');
        entry.button = button; entry.actions.append(button);
        positionReaderPopover(this.popover, entry.rect, { maxWidth: 460 });
    }

    private referenceButton(action: () => Promise<void>): HTMLButtonElement {
        const labels = readerWords(() => this.host.labels());
        const button = readerLabel(this.iconButton('quote', labels.reference, action), () => this.host.labels().reference);
        button.classList.add('reader-source-reference');
        if (!this.host.canReference()) {
            button.disabled = true;
            readerAttribute(button, 'data-tooltip', () => this.host.labels().referenceUnavailable);
            readerAttribute(button, 'aria-label', () => this.host.labels().referenceUnavailable);
        }
        return button;
    }

    private appendTemporaryDiscussion(actions: HTMLElement, location: ReaderReferenceLocation, markdown?: string): void {
        if (!this.host.temporaryDiscussion || !this.host.canTemporaryDiscussion?.() || !this.host.canReference()) return;
        const label = () => this.host.labels().temporaryDiscussion || 'Temporary discussion';
        actions.append(readerLabel(this.iconButton('temporary-discussion', label(), async () => {
            await this.host.temporaryDiscussion!(location, markdown);
            this.dismiss();
        }), label));
    }

    private appendSeminar(actions: HTMLElement, location: ReaderReferenceLocation, markdown?: string): void {
        if (!this.host.seminar || !this.host.canSeminar?.()) return;
        const label = () => this.host.labels().seminar || 'Open seminar';
        actions.append(readerLabel(this.iconButton('seminar', label(), async () => {
            await this.host.seminar!(location, markdown);
            this.closeSelection();
        }), label));
    }

    private iconButton(icon: ReaderIconName, label: string, action: (button: HTMLButtonElement) => void | Promise<void>): HTMLButtonElement {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'reader-source-action';
        button.append(readerIcon(icon));
        button.dataset.tooltip = label;
        button.setAttribute('aria-label', label);
        button.addEventListener('click', async () => {
            if (button.disabled) return;
            button.disabled = true;
            try { await action(button); }
            catch (error) {
                console.warn('[math-workspace] Source action failed', error);
                if (this.popover?.contains(button)) {
                    const message = this.popover.querySelector<HTMLElement>('[role="alert"]') || document.createElement('p');
                    message.className = 'reader-source-message';
                    message.setAttribute('role', 'alert');
                    readerText(message, () => this.host.labels().failed);
                    this.popover.append(message);
                }
            } finally { button.disabled = false; }
        });
        return button;
    }

    private async copyAndMark(button: HTMLButtonElement, value: string): Promise<void> {
        const copied = await copyReaderText(value);
        if (!copied) return;
        this.markCopied(button);
    }

    private markCopied(button: HTMLButtonElement): void {
        const previous = this.copiedLabels.get(button);
        if (previous) { window.clearTimeout(previous.timer); previous.restore(); }
        button.classList.add('is-copied');
        const restore = readerTemporaryLabel(button, () => this.host.labels().copied);
        const timer = window.setTimeout(() => {
            button.classList.remove('is-copied');
            restore(); this.copiedLabels.delete(button);
        }, 1200);
        this.copiedLabels.set(button, { timer, restore });
    }
}
