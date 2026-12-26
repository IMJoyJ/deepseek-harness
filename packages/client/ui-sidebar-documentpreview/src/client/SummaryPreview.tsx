/** Transient Markdown read from a compaction event by its Chat row. */
import { FileTypeIcon, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './TextPreview.module.css'
import markdown from './markdown/MarkdownBody.module.css'

/** @param props - current tab navigation, optional summary action slot renderer, and Markdown labels.
 * @returns the summary or its expired state after a page reload.
 */
export function SummaryPreview({
  useTabInfo, renderSlot, t,
}: PropsRuntime<'sidebar.right.pane.tab'>
  & PropsRenderSlots<'sidebar.right.tab.compaction-summary.actions'>
  & PropsLocale<'documentMarkdown'>) {
  const params = useTabInfo().tab.navigation.params
  const text = params && 'summaryMarkdown' in params ? params.summaryMarkdown : undefined
  const summarySeq = params && 'summarySeq' in params && typeof params.summarySeq === 'number'
    ? params.summarySeq : undefined
  const actions = text === undefined
    ? null
    : renderSlot('sidebar.right.tab.compaction-summary.actions', {
      summaryMarkdown: text,
      ...summarySeq === undefined ? {} : { summarySeq },
    })
  return <section className={css.body} aria-label={t('summary.title')} data-compaction-preview>
    {actions}
    {text === undefined ? <p className={css.statusLine} role="status">{t('summary.expired')}</p>
      : <div className={markdown.document} data-document-markdown>
        <MarkdownText text={text} labels={{
          code: { copyLabel: t('code.copy'), copiedLabel: t('code.copied'), toolbarLabels: {
            codeLabel: t('codeBlock.title'), wrapLabel: t('codeBlock.wrap'), unwrapLabel: t('codeBlock.unwrap'),
          } }, footnotes: t('footnotes'),
        }} />
      </div>}
  </section>
}

/** @param props - current locale.
 * @returns the Markdown tab icon and localized summary title.
 */
export function SummaryTitle({ t }: PropsLocale<'documentMarkdown'>) {
  return <><FileTypeIcon kind="markdown" size={16} className={css.titleIcon} />{t('summary.title')}</>
}
