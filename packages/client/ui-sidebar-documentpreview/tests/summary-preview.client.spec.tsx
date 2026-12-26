// @vitest-environment jsdom
/** Summary tabs display only the Markdown supplied by the current navigation. */
import type { ComponentProps } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { SummaryPreview, SummaryTitle } from '../src/client/SummaryPreview.tsx'
import { harness, t } from './fixtures.client.ts'

afterEach(cleanup)

const noopRenderSlot: ComponentProps<typeof SummaryPreview>['renderSlot'] = () => null

function summaryProps(
  params?: Record<string, unknown>,
  renderSlot: ComponentProps<typeof SummaryPreview>['renderSlot'] = noopRenderSlot,
): ComponentProps<typeof SummaryPreview> {
  const { __renders: _drop, ...rest } = harness().props({ revision: 1, params })
  return { ...rest, renderSlot, t }
}

it('shows the recorded Markdown and names the region after the summary tab', () => {
  render(<SummaryPreview {...summaryProps({ summaryMarkdown: '## Recorded summary' })} />)
  expect(screen.getByRole('region', { name: 'summary.title' }).contains(
    screen.getByRole('heading', { name: 'Recorded summary', level: 2 }),
  )).toBe(true)
})

it.each([undefined, { line: 1 }])('shows the expired state without summary content', (params) => {
  render(<SummaryPreview {...summaryProps(params)} />)
  expect(screen.getByRole('status').textContent).toBe('summary.expired')
})

it('uses the localized title and Markdown glyph in the tab strip', () => {
  const { container } = render(<SummaryTitle t={t} />)
  expect(container.textContent).toBe('summary.title')
  expect(container.querySelector('svg[width="16"] [data-file-type-mark]')).toBeTruthy()
})

it('forwards summarySeq and summaryMarkdown to the compaction-summary actions slot', () => {
  const received: unknown[] = []
  render(
    <SummaryPreview
      {...summaryProps(
        { summaryMarkdown: '## Pinned\n- Rule 1', summarySeq: 17 },
        (name, owner) => {
          received.push([name, owner])
          return <div data-testid="summary-action-slot">edit-action</div>
        },
      )}
    />,
  )
  expect(screen.getByTestId('summary-action-slot').textContent).toBe('edit-action')
  expect(received).toEqual([
    ['sidebar.right.tab.compaction-summary.actions', { summaryMarkdown: '## Pinned\n- Rule 1', summarySeq: 17 }],
  ])
})
