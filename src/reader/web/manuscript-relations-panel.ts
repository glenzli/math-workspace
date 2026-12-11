import type {
    ManuscriptLocation, ManuscriptObject, ManuscriptRelations, ManuscriptSourceSelection
} from '../manuscript-relation-types';

export interface ManuscriptRelationsHost {
    filePath: string;
    draft: boolean;
    language: 'zh' | 'en';
    source?: ManuscriptSourceSelection;
    request(path: string, init?: RequestInit): Promise<Response>;
    current(): boolean;
    locate(location: ManuscriptLocation): void;
    saved(): void;
    reposition(): void;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
}

const objectTitle = (object: ManuscriptObject) => [object.display, object.title].filter(Boolean).join(' · ');

/** The optional panel is requested from the bundled runtime only when opened. */
export async function mountManuscriptRelations(container: HTMLElement, host: ManuscriptRelationsHost): Promise<void> {
    const t = (zh: string, en: string) => host.language === 'zh' ? zh : en;
    const readRoute = '/api/manuscript-relations?path=' + encodeURIComponent(host.filePath);
    let selectedSource = host.source;
    const message = element('p', '', 'reader-document-stage-hint');
    message.setAttribute('role', 'status');

    function button(text: string, action: () => void): HTMLButtonElement {
        const node = element('button', text, 'reader-chapter-entry');
        node.type = 'button';
        node.addEventListener('click', action);
        return node;
    }

    function location(text: string, value: ManuscriptLocation): HTMLButtonElement {
        return button(text, () => host.locate(value));
    }

    function section(title: string): HTMLElement {
        const node = element('section', '', 'reader-chapter-list');
        const heading = element('strong', title);
        node.append(heading);
        container.append(node);
        return node;
    }

    function details(title: string, excerpt: string): HTMLDetailsElement {
        const node = element('details'), summary = element('summary', title);
        const body = element('pre', excerpt);
        body.style.whiteSpace = 'pre-wrap';
        body.style.overflowWrap = 'anywhere';
        body.style.maxHeight = '180px';
        body.style.overflow = 'auto';
        node.append(summary, body);
        return node;
    }

    async function render(status = ''): Promise<void> {
        try {
            const response = await host.request(readRoute);
            if (!response.ok) throw new Error();
            const data = await response.json() as ManuscriptRelations;
            if (!host.current() || data.filePath !== host.filePath) return;
            message.textContent = status;
            container.replaceChildren(message);
            if (selectedSource && data.targets.length) {
                const source = selectedSource;
                const form = section(t('保存已选草稿出处', 'Save the selected draft source'));
                const sourceInfo = [source.filePath.split('/').pop(), `L${source.startLine}–${source.endLine}`].join(' · ');
                form.append(element('p', sourceInfo, 'reader-document-stage-hint'));
                const picker = element('select', '', 'reader-panel-search');
                picker.setAttribute('aria-label', t('正文中的目标', 'Target in this manuscript'));
                const prompt = element('option', t('选择正文对象', 'Choose a formal object'));
                prompt.value = ''; prompt.disabled = true; picker.append(prompt);
                for (const target of data.targets) {
                    const option = element('option', objectTitle(target)); option.value = target.id; picker.append(option);
                }
                picker.value = '';
                const save = button(t('记录出处', 'Save source'), () => {
                    const targetId = picker.value;
                    if (!targetId || save.disabled) return;
                    save.disabled = true; picker.disabled = true;
                    message.textContent = t('正在记录出处…', 'Saving source…');
                    void (async () => {
                        try {
                            const result = await host.request('/api/manuscript-relations', {
                                method: 'POST', headers: { 'content-type': 'application/json' },
                                body: JSON.stringify({ source, targetId })
                            });
                            if (!result.ok) {
                                message.textContent = result.status === 409
                                    ? t('草稿或目标有改动。请重新选择出处后再保存。', 'The draft or target changed. Select the source again.')
                                    : t('无法记录出处。请检查所选范围和项目文件权限。', 'Could not save the source. Check the selection and project file permissions.');
                                return;
                            }
                            host.saved();
                            if (!host.current()) return;
                            selectedSource = undefined;
                            await render(t('已记录出处。', 'Source saved.'));
                        } catch {
                            if (host.current()) message.textContent = t('无法记录出处。可以重试。', 'Could not save the source. Try again.');
                        } finally { picker.disabled = false; save.disabled = false; }
                    })();
                });
                save.disabled = true;
                picker.addEventListener('change', () => { save.disabled = !picker.value; });
                form.append(picker, save);
            }

            if (data.sources.length) {
                const list = section(host.draft ? t('已采用到正文', 'Used in the manuscript') : t('草稿出处', 'Draft sources'));
                for (const relation of data.sources) {
                    const row = element('div');
                    const range = `L${relation.source.startLine}–${relation.source.endLine}`;
                    const origin = relation.currentSource;
                    const originTitle = `${relation.sourceTitle} · ${range}`;
                    const targetTitle = relation.target ? objectTitle(relation.target) : t('原正文对象', 'Original formal object') + ' · ' + relation.targetId;
                    row.append(element('strong', host.draft ? originTitle : targetTitle));
                    if (host.draft) {
                        if (relation.target) row.append(location(targetTitle, relation.target));
                        else row.append(element('p', targetTitle, 'reader-document-stage-hint'));
                    } else if (origin) row.append(location(originTitle, origin));
                    else row.append(element('p', originTitle, 'reader-document-stage-hint'));
                    const revision = relation.source.commit
                        ? `Git · ${relation.source.commit.slice(0, 8)}`
                        : t('保存时的草稿片段', 'Draft excerpt at capture');
                    const snapshot = details(revision, relation.source.excerpt);
                    if (relation.source.commit) snapshot.title = relation.source.commit;
                    row.append(snapshot);
                    list.append(row);
                }
            }

            if (data.examples.length) {
                const list = section(t('例与反例的显式引用', 'Explicit example and counterexample references'));
                for (const link of data.examples) {
                    const row = element('div');
                    const quote = details(t('查看引用原文', 'Read the reference in context'), link.context);
                    quote.append(location(t(`定位引用 · 第 ${link.referenceLine} 行`, `Go to reference · line ${link.referenceLine}`),
                        { ...link.example, line: link.referenceLine }));
                    row.append(location(objectTitle(link.example), link.example), location(objectTitle(link.target), link.target), quote);
                    list.append(row);
                }
            }
            if (host.draft) {
                container.append(element('p', selectedSource
                    ? t('打开正文稿件，在同一面板里选择落点。', 'Open the formal manuscript and choose a target in this panel.')
                    : t('选中草稿文字，用选区菜单里的「记为出处」选择片段。', 'Select a draft passage and choose “Use as source”.'), 'reader-document-stage-hint'));
            } else if (!data.sources.length && !data.examples.length && !(selectedSource && data.targets.length)) {
                container.append(element('p', t('本页没有已记录的出处或例证引用。', 'This page has no recorded sources or example references.'), 'reader-document-stage-hint'));
            }
            host.reposition();
        } catch {
            if (!host.current()) return;
            message.textContent = t('无法读取来源与例证。', 'Could not load sources and examples.');
            container.replaceChildren(message, button(t('重试', 'Retry'), () => void render()));
            host.reposition();
        }
    }

    message.textContent = t('正在读取来源与例证…', 'Loading sources and examples…');
    container.replaceChildren(message);
    await render();
}
