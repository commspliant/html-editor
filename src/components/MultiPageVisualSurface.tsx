import {
  forwardRef,
  memo,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type MutableRefObject,
  type RefObject,
} from 'react'
import { extractFontStylesheets } from '../core/fontFamily'
import { PAGE_SURFACE_ATTR, queryPageSurface, queryPageSurfaceIndex } from '../core/multiPage'
import { createPageHeightCache, estimatePageRowHeight, buildPrefixSums } from '../core/pageRowHeight'
import {
  absorbLooseBlocksIntoPageShell,
  ensurePageShell,
  ensureSizedPageShellLayout,
  focusCaretInPageShell,
  normalizeCaretInPageShell,
  queryPageShell,
  reconcileCaretAfterBlockAbsorb,
  syncPageHolderBackground,
} from '../core/page'
import { syncPageCanvasLayout } from '../core/pageCanvasLayout'
import { normalizePageBackgroundLayerInHolder } from '../core/pageBackgroundImage'
import type { PageMarginSidesPx } from '../core/pageCanvasLayout'
import { hasPrintLayout } from '../core/printLayout'
import { stripPageAtRuleFromHtml } from '../core/pageAtRule'
import type { HydrateEmbeddedImages } from '../core/documentEquality'
import { syncVisualBodyHtml } from '../core/visualBodySync'
import { handleContentEditableDrop, handleContentEditablePaste } from '../core/pasteHtml'
import { templateMarkupPreserved } from '../core/templateTags'
import type { RulerUnit } from '../core/rulerUnits'
import { useVirtualPageRange, findFirstVisiblePageIndex, findLastVisiblePageIndex } from '../hooks/useVirtualPageRange'
import { useT } from '../i18n/LocaleProvider'
import { useMultiPageRulerMetrics } from './useMultiPageRulerMetrics'
import { RulerHorizontalHeader, RulerPageRow, buildPageZoomContentStyle } from './RulerVisualFrame'
import styles from './Editor.module.css'

export type MultiPageVisualSurfaceHandle = {
  getContainer: () => HTMLDivElement | null
  getActivePageRoot: () => HTMLElement | null
  getActivePageIndex: () => number
  flushPageHtml: (index: number) => string | null
  /** Flush live HTML for every currently mounted page that has pending input. */
  flushDirtyPages: () => void
  ensurePageMounted: (index: number) => void
  focusPageAt: (index: number) => void
  activatePageAt: (index: number) => void
}

type MultiPageVisualSurfaceProps = {
  pages: readonly string[]
  activePageIndex: number
  hasSelectedPage?: boolean
  scrollRootRef?: RefObject<HTMLElement | null>
  onActivePageIndexChange: (index: number) => void
  onPageSelected?: (index: number) => void
  onPageChange: (index: number, html: string) => void
  onPageFlush?: (index: number, html: string) => void
  suppressPageFlushRef?: MutableRefObject<boolean>
  pendingInsertPageFocusRef?: MutableRefObject<number | null>
  placeholder?: string
  disabled?: boolean
  rulerVisible?: boolean
  rulerUnit?: RulerUnit
  /** Viewport zoom factor for converting screen pointer deltas to document px during ruler drag. */
  zoomScale?: number
  onMarginChange?: (pageIndex: number, margins: PageMarginSidesPx) => void
  onMarginPreview?: (pageIndex: number, margins: PageMarginSidesPx) => void
  onIndentChange?: (indent: { firstLineIndentPx?: number; leftIndentPx?: number; rightIndentPx?: number }) => void
  onBeforeInput?: (event: InputEvent) => void
  resolveEmbeddedImageDataUrl?: (id: string) => string | null
  hydrateEmbeddedImages?: HydrateEmbeddedImages
  onPointerDown?: (event: ReactPointerEvent<HTMLDivElement>) => void
  onMouseUp?: (event: ReactMouseEvent<HTMLDivElement>) => void
  onContextMenu?: (event: ReactMouseEvent<HTMLDivElement>) => void
  pageLayoutEnabled?: boolean
  /** Controlled mode: parent `pages` prop changed and mounted surfaces were synced. */
  onPropPagesSynced?: (indices: readonly number[]) => void
}

type PageRowGeometry = ReturnType<
  ReturnType<typeof useMultiPageRulerMetrics>['geometryForPage']
>

type MemoizedPageRowProps = {
  index: number
  pageHtml: string
  showVerticalRuler: boolean
  pageSized: boolean
  geometry: PageRowGeometry
  rulerUnit: RulerUnit
  zoomScale: number
  placeholder?: string
  disabled?: boolean
  visualEditorAria: string
  onActivate: (index: number) => void
  onPointerDown: (index: number, event: ReactPointerEvent<HTMLDivElement>) => void
  onPageChange: (index: number, html: string) => void
  onPageFlush?: (index: number, html: string) => void
  suppressPageFlushRef?: MutableRefObject<boolean>
  dirtyHtmlByIndexRef?: MutableRefObject<Map<number, string>>
  onMeasured?: (index: number, height: number) => void
  onMarginChange?: (index: number, sides: PageMarginSidesPx) => void
  onMarginPreview?: (index: number, sides: PageMarginSidesPx) => void
  onMouseUp?: (event: ReactMouseEvent<HTMLDivElement>) => void
  onContextMenu?: (event: ReactMouseEvent<HTMLDivElement>) => void
  onRulerRefresh: () => void
}

const MemoizedPageRow = memo(function MemoizedPageRow({
  index,
  pageHtml,
  showVerticalRuler,
  pageSized,
  geometry,
  rulerUnit,
  zoomScale,
  placeholder,
  disabled,
  visualEditorAria,
  onActivate,
  onPointerDown,
  onPageChange,
  onPageFlush,
  suppressPageFlushRef,
  dirtyHtmlByIndexRef,
  onMeasured,
  onMarginChange,
  onMarginPreview,
  onMouseUp,
  onContextMenu,
  onRulerRefresh,
}: MemoizedPageRowProps) {
  const surfaceRef = useRef<HTMLDivElement | null>(null)
  const pageBlockRef = useRef<HTMLDivElement>(null)
  const htmlSnapshotRef = useRef('')
  const dirtyRef = useRef(false)
  const onPageFlushRef = useRef(onPageFlush)
  onPageFlushRef.current = onPageFlush
  const onMeasuredRef = useRef(onMeasured)
  onMeasuredRef.current = onMeasured

  useLayoutEffect(() => {
    const block = pageBlockRef.current
    if (!block || !onMeasuredRef.current) return
    const report = () => onMeasuredRef.current?.(index, block.offsetHeight)
    report()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(report)
    observer.observe(block)
    return () => observer.disconnect()
  }, [index, pageHtml, pageSized, showVerticalRuler])

  const assignSurfaceRef = useCallback((node: HTMLDivElement | null) => {
    surfaceRef.current = node
    if (node) {
      htmlSnapshotRef.current = node.innerHTML
    }
  }, [])

  useLayoutEffect(() => {
    return () => {
      if (suppressPageFlushRef?.current) return
      if (!dirtyRef.current || !onPageFlushRef.current) return
      onPageFlushRef.current(index, htmlSnapshotRef.current)
      dirtyHtmlByIndexRef?.current.delete(index)
    }
  }, [index, suppressPageFlushRef, dirtyHtmlByIndexRef])

  return (
    <RulerPageRow
      pageBlockRef={pageBlockRef}
      showVerticalRuler={showVerticalRuler}
      pageSized={pageSized}
      geometry={geometry}
      rulerUnit={rulerUnit}
      zoomScale={zoomScale}
      pageBlockStyle={{
        marginTop: index > 0 ? '1.5rem' : '0',
      }}
      onMarginChange={(sides) => {
        onMarginChange?.(index, sides)
      }}
      onMarginPreview={(sides) => {
        onMarginPreview?.(index, sides)
      }}
    >
      <div
        ref={assignSurfaceRef}
        className={`${styles.surface} ${styles.visual} ${pageSized ? styles.pageSurface : ''}`}
        {...{ [PAGE_SURFACE_ATTR]: '' }}
        data-page-index={index}
        contentEditable={!disabled}
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={visualEditorAria}
        aria-disabled={disabled || undefined}
        data-placeholder={index === 0 ? placeholder : undefined}
        onFocus={(event) => {
          const surface = event.currentTarget
          absorbLooseBlocksIntoPageShell(surface)
          normalizeCaretInPageShell(surface)
          onActivate(index)
        }}
        onPointerDown={(event) => onPointerDown(index, event)}
        onMouseUp={onMouseUp}
        onContextMenu={onContextMenu}
        onPaste={
          disabled
            ? undefined
            : (event) => {
                handleContentEditablePaste(event, event.currentTarget)
              }
        }
        onDrop={
          disabled
            ? undefined
            : (event) => {
                handleContentEditableDrop(event, event.currentTarget)
              }
        }
        onInput={(event) => {
          const surface = event.currentTarget
          dirtyRef.current = true
          htmlSnapshotRef.current = surface.innerHTML
          const { absorbedBlocks } = absorbLooseBlocksIntoPageShell(surface)
          htmlSnapshotRef.current = surface.innerHTML
          dirtyHtmlByIndexRef?.current.set(index, htmlSnapshotRef.current)
          onPageChange(index, surface.innerHTML)
          if (absorbedBlocks.length > 0) {
            const count = absorbedBlocks.length
            requestAnimationFrame(() => reconcileCaretAfterBlockAbsorb(surface, count))
          }
          onRulerRefresh()
        }}
      />
    </RulerPageRow>
  )
}, arePageRowPropsEqual)

function arePageRowPropsEqual(prev: MemoizedPageRowProps, next: MemoizedPageRowProps): boolean {
  return (
    prev.index === next.index &&
    prev.pageHtml === next.pageHtml &&
    prev.showVerticalRuler === next.showVerticalRuler &&
    prev.pageSized === next.pageSized &&
    prev.geometry === next.geometry &&
    prev.rulerUnit === next.rulerUnit &&
    prev.zoomScale === next.zoomScale &&
    prev.placeholder === next.placeholder &&
    prev.disabled === next.disabled &&
    prev.visualEditorAria === next.visualEditorAria
  )
}

export const MultiPageVisualSurface = forwardRef<
  MultiPageVisualSurfaceHandle,
  MultiPageVisualSurfaceProps
>(function MultiPageVisualSurface(
  {
    pages,
    activePageIndex,
    hasSelectedPage = false,
    scrollRootRef,
    onActivePageIndexChange,
    onPageSelected,
    onPageChange,
    onPageFlush,
    suppressPageFlushRef,
    pendingInsertPageFocusRef,
    placeholder,
    disabled,
    rulerVisible = true,
    rulerUnit = 'in',
    zoomScale = 1,
    onMarginChange,
    onMarginPreview,
    onIndentChange,
    onBeforeInput,
    resolveEmbeddedImageDataUrl,
    hydrateEmbeddedImages,
    onPointerDown,
    onMouseUp,
    onContextMenu,
    pageLayoutEnabled = true,
    onPropPagesSynced,
  },
  ref,
) {
  const t = useT()
  const containerRef = useRef<HTMLDivElement>(null)
  const activeIndexRef = useRef(activePageIndex)
  activeIndexRef.current = activePageIndex
  const onBeforeInputRef = useRef(onBeforeInput)
  onBeforeInputRef.current = onBeforeInput
  const onPageChangeRef = useRef(onPageChange)
  onPageChangeRef.current = onPageChange
  const onPageFlushRef = useRef(onPageFlush)
  onPageFlushRef.current = onPageFlush
  const onPageSelectedRef = useRef(onPageSelected)
  onPageSelectedRef.current = onPageSelected
  const onPointerDownRef = useRef(onPointerDown)
  onPointerDownRef.current = onPointerDown
  const onMarginChangeRef = useRef(onMarginChange)
  onMarginChangeRef.current = onMarginChange
  const onMarginPreviewRef = useRef(onMarginPreview)
  onMarginPreviewRef.current = onMarginPreview
  const prevPagesRef = useRef<readonly string[] | null>(null)
  const prevVisibleIndicesRef = useRef<readonly number[]>([])
  const heightCacheRef = useRef(createPageHeightCache())
  const suppressPageFlushRefProp = suppressPageFlushRef
  const dirtyHtmlByIndexRef = useRef(new Map<number, string>())

  const getActiveIndex = useCallback(() => activeIndexRef.current, [])

  const getRowHeight = useCallback(
    (index: number) => heightCacheRef.current.get(index, pages[index] ?? ''),
    [pages],
  )

  const {
    visibleIndices,
    topSpacerHeight,
    bottomSpacerHeight,
    scrollToIndex,
    notifyRowMeasured,
  } = useVirtualPageRange({
    scrollElementRef: scrollRootRef ?? containerRef,
    pageCount: pages.length,
    getRowHeight,
    activePageIndex,
    pinActivePage: hasSelectedPage,
  })

  const { geometryForPage, indentState, refresh: refreshRulerMetrics } = useMultiPageRulerMetrics(
    containerRef,
    pages,
    visibleIndices,
    getActiveIndex,
    pageLayoutEnabled,
    zoomScale,
  )

  const rulerContextIndex = hasSelectedPage ? activePageIndex : 0
  const rulerContextHtml = pages[rulerContextIndex] ?? ''
  const pageHasPrintLayout = useCallback(
    (index: number) => pageLayoutEnabled && hasPrintLayout(pages[index] ?? ''),
    [pageLayoutEnabled, pages],
  )
  const showHorizontalRulers =
    pageLayoutEnabled && rulerVisible && hasPrintLayout(rulerContextHtml)

  const scrollToPage = useCallback(
    (index: number) => {
      scrollToIndex(index)
      requestAnimationFrame(() => {
        const container = containerRef.current
        if (!container) return
        const surface = queryPageSurface(container, index)
        if (surface) normalizeCaretInPageShell(surface)
      })
    },
    [scrollToIndex],
  )

  const scrollPageIntoViewIfNeeded = useCallback(
    (index: number) => {
      if (index < 0 || index >= pages.length) return
      const scrollElement = scrollRootRef?.current ?? containerRef.current
      if (!scrollElement) return
      const prefixSums = buildPrefixSums(pages.length, getRowHeight)
      const scrollTop = scrollElement.scrollTop
      const viewportBottom = scrollTop + scrollElement.clientHeight
      const firstVisible = findFirstVisiblePageIndex(scrollTop, prefixSums, pages.length)
      const lastVisible = findLastVisiblePageIndex(viewportBottom, prefixSums, pages.length)
      if (index >= firstVisible && index <= lastVisible) return
      scrollToIndex(index)
    },
    [getRowHeight, pages.length, scrollRootRef, scrollToIndex],
  )

  const focusPageAt = useCallback(
    (index: number) => {
      scrollPageIntoViewIfNeeded(index)
      requestAnimationFrame(() => {
        const container = containerRef.current
        if (!container) return
        const surface = queryPageSurface(container, index)
        if (surface) focusCaretInPageShell(surface)
      })
    },
    [scrollPageIntoViewIfNeeded],
  )

  const scrollPageIntoViewIfNeededRef = useRef(scrollPageIntoViewIfNeeded)
  scrollPageIntoViewIfNeededRef.current = scrollPageIntoViewIfNeeded

  useLayoutEffect(() => {
    scrollPageIntoViewIfNeededRef.current(activePageIndex)
  }, [activePageIndex, pages.length])

  useLayoutEffect(() => {
    const ref = pendingInsertPageFocusRef
    if (!ref) return
    const pendingIndex = ref.current
    if (pendingIndex === null || pendingIndex === undefined) return
    ref.current = null
    focusPageAt(pendingIndex)
  }, [activePageIndex, pages.length, pendingInsertPageFocusRef, focusPageAt])

  const activatePage = useCallback(
    (index: number) => {
      activeIndexRef.current = index
      if (index !== activePageIndex) onActivePageIndexChange(index)
      onPageSelectedRef.current?.(index)
      if (!visibleIndices.includes(index)) {
        scrollToPage(index)
        return
      }
      refreshRulerMetrics()
      const container = containerRef.current
      if (!container) return
      const surface = queryPageSurface(container, index)
      if (surface) {
        requestAnimationFrame(() => normalizeCaretInPageShell(surface))
      }
    },
    [activePageIndex, onActivePageIndexChange, refreshRulerMetrics, scrollToPage, visibleIndices],
  )

  const flushMountedPageHtml = useCallback((options?: { dirtyOnly?: boolean }) => {
    if (suppressPageFlushRefProp?.current) return
    const dirtyOnly = options?.dirtyOnly !== false
    const container = containerRef.current
    if (dirtyOnly) {
      for (const [index, html] of dirtyHtmlByIndexRef.current) {
        onPageFlushRef.current?.(index, html)
      }
      dirtyHtmlByIndexRef.current.clear()
      return
    }
    if (!container) return
    for (const node of container.querySelectorAll<HTMLElement>(`[${PAGE_SURFACE_ATTR}]`)) {
      const index = queryPageSurfaceIndex(node)
      if (index === null) continue
      onPageFlushRef.current?.(index, node.innerHTML)
    }
    dirtyHtmlByIndexRef.current.clear()
  }, [suppressPageFlushRefProp])

  useImperativeHandle(ref, () => ({
    getContainer: () => containerRef.current,
    getActivePageRoot: () => {
      const container = containerRef.current
      if (!container) return null
      return queryPageSurface(container, activeIndexRef.current)
    },
    getActivePageIndex: () => activeIndexRef.current,
    flushPageHtml: (index: number) => {
      const container = containerRef.current
      if (!container) return null
      return queryPageSurface(container, index)?.innerHTML ?? null
    },
    flushDirtyPages: () => {
      flushMountedPageHtml({ dirtyOnly: true })
    },
    ensurePageMounted: (index: number) => {
      scrollToPage(index)
    },
    focusPageAt,
    activatePageAt: activatePage,
  }))

  const syncSurfaceHtml = useCallback((
    index: number,
    surface: HTMLElement,
    html: string,
    options?: { forceBodySync?: boolean },
  ) => {
    const body = stripPageAtRuleFromHtml(extractFontStylesheets(html).body)
    const isFocused = surface === document.activeElement
    if (options?.forceBodySync || !isFocused) {
      syncVisualBodyHtml(surface, body, {
        resolveDataUrl: resolveEmbeddedImageDataUrl,
        hydrateEmbeddedImages,
      })
    }
    if (pageLayoutEnabled) {
      ensurePageShell(surface)
      absorbLooseBlocksIntoPageShell(surface)
      const normalized = normalizePageBackgroundLayerInHolder(surface)
      syncPageHolderBackground(surface)
      syncPageCanvasLayout(surface, html)
      const shell = queryPageShell(surface)
      if (shell) ensureSizedPageShellLayout(surface, shell)
      if (normalized) {
        const storedBody = stripPageAtRuleFromHtml(extractFontStylesheets(html).body)
        if (
          surface.innerHTML !== storedBody &&
          templateMarkupPreserved(storedBody, surface)
        ) {
          onPageChangeRef.current(index, surface.innerHTML)
        }
      }
    }
  }, [hydrateEmbeddedImages, pageLayoutEnabled, resolveEmbeddedImageDataUrl])

  useLayoutEffect(() => {
    heightCacheRef.current.clear()
  }, [pages.length])

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return
    const prev = prevPagesRef.current
    const lengthChanged = prev === null || prev.length !== pages.length
    const suppressFlush = Boolean(suppressPageFlushRefProp?.current)
    // WE-022: persist in-progress edits before page-array length changes so
    // force-sync / virtualization remount cannot drop them.
    if (lengthChanged && prev !== null && !suppressFlush) {
      flushMountedPageHtml({ dirtyOnly: true })
    }
    if (lengthChanged) {
      scrollPageIntoViewIfNeededRef.current(activePageIndex)
    }
    const prevVisible = new Set(prevVisibleIndicesRef.current)
    const indicesToSync = new Set<number>(visibleIndices)
    if (lengthChanged) {
      indicesToSync.add(activePageIndex)
    }
    const propSyncedIndices: number[] = []
    for (const index of indicesToSync) {
      const newlyVisible = !prevVisible.has(index)
      const pageChanged = pages[index] !== prev?.[index]
      if (!lengthChanged && !newlyVisible && !pageChanged) continue
      const surface = queryPageSurface(container, index)
      if (surface) {
        const forceBodySync =
          pageChanged ||
          (lengthChanged && (suppressFlush || pageChanged || prev === null))
        syncSurfaceHtml(index, surface, pages[index] ?? '', { forceBodySync })
        if (!lengthChanged && pageChanged) {
          propSyncedIndices.push(index)
        }
      }
    }
    if (propSyncedIndices.length > 0) {
      onPropPagesSynced?.(propSyncedIndices)
    }
    prevPagesRef.current = pages
    prevVisibleIndicesRef.current = visibleIndices
    if (lengthChanged && suppressPageFlushRefProp?.current) {
      suppressPageFlushRefProp.current = false
    }
    const frame = requestAnimationFrame(refreshRulerMetrics)
    return () => cancelAnimationFrame(frame)
  }, [
    activePageIndex,
    flushMountedPageHtml,
    pages,
    suppressPageFlushRefProp,
    syncSurfaceHtml,
    refreshRulerMetrics,
    visibleIndices,
    onPropPagesSynced,
  ])

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return
    const handler = (event: Event) => {
      const input = event as InputEvent
      const target = input.target
      if (
        !disabled &&
        input.inputType === 'insertFromDrop' &&
        input.dataTransfer &&
        target instanceof HTMLElement
      ) {
        handleContentEditableDrop(
          { dataTransfer: input.dataTransfer, preventDefault: () => input.preventDefault() },
          target,
        )
      }
      onBeforeInputRef.current?.(input)
    }
    container.addEventListener('beforeinput', handler)
    return () => container.removeEventListener('beforeinput', handler)
  }, [disabled])

  const handlePointerDown = useCallback((index: number, event: ReactPointerEvent<HTMLDivElement>) => {
    activatePage(index)
    onPointerDownRef.current?.(event)
  }, [activatePage])

  const handlePageChange = useCallback((index: number, html: string) => {
    onPageChangeRef.current(index, html)
  }, [])

  const handlePageFlush = useCallback((index: number, html: string) => {
    onPageFlushRef.current?.(index, html)
  }, [])

  const handleRowMeasured = useCallback(
    (index: number, height: number) => {
      const estimate = estimatePageRowHeight(pages[index] ?? '', index)
      const stableHeight = Math.max(height, estimate)
      heightCacheRef.current.set(index, stableHeight)
      notifyRowMeasured(index, stableHeight)
    },
    [notifyRowMeasured, pages],
  )

  const handleMarginChange = useCallback((index: number, sides: PageMarginSidesPx) => {
    onMarginChangeRef.current?.(index, sides)
  }, [])

  const handleMarginPreview = useCallback((index: number, sides: PageMarginSidesPx) => {
    onMarginPreviewRef.current?.(index, sides)
  }, [])

  const visualEditorAria = t('visualEditorAria')

  const pageRows = useMemo(
    () =>
      visibleIndices.map((index) => (
        <MemoizedPageRow
          key={index}
          index={index}
          pageHtml={pages[index] ?? ''}
          showVerticalRuler={showHorizontalRulers && pageHasPrintLayout(index)}
          pageSized={pageHasPrintLayout(index)}
          geometry={geometryForPage(index)}
          rulerUnit={rulerUnit}
          zoomScale={zoomScale}
          placeholder={placeholder}
          disabled={disabled}
          visualEditorAria={visualEditorAria}
          onActivate={activatePage}
          onPointerDown={handlePointerDown}
          onPageChange={handlePageChange}
          onPageFlush={handlePageFlush}
          suppressPageFlushRef={suppressPageFlushRefProp}
          dirtyHtmlByIndexRef={dirtyHtmlByIndexRef}
          onMeasured={handleRowMeasured}
          onMarginChange={handleMarginChange}
          onMarginPreview={handleMarginPreview}
          onMouseUp={onMouseUp}
          onContextMenu={onContextMenu}
          onRulerRefresh={refreshRulerMetrics}
        />
      )),
    [
      activatePage,
      disabled,
      geometryForPage,
      handleMarginChange,
      handleMarginPreview,
      handlePageChange,
      handlePageFlush,
      handlePointerDown,
      handleRowMeasured,
      onContextMenu,
      onMouseUp,
      pageHasPrintLayout,
      pages,
      placeholder,
      refreshRulerMetrics,
      rulerUnit,
      showHorizontalRulers,
      visibleIndices,
      visualEditorAria,
      zoomScale,
    ],
  )

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: showHorizontalRulers ? 'center' : 'stretch',
        width: '100%',
        minHeight: '100%',
        position: 'relative',
      }}
    >
      <RulerHorizontalHeader
        showRulers={showHorizontalRulers}
        geometry={geometryForPage(rulerContextIndex)}
        indentState={indentState}
        rulerUnit={rulerUnit}
        zoomScale={zoomScale}
        onMarginChange={(sides) => {
          onMarginChange?.(rulerContextIndex, sides)
        }}
        onMarginPreview={(sides) => {
          onMarginPreview?.(rulerContextIndex, sides)
        }}
        onIndentChange={(indents) => {
          onIndentChange?.(indents)
        }}
      />

      <div
        className={styles.pageZoomContent}
        style={buildPageZoomContentStyle(zoomScale)}
      >
        <div
          ref={containerRef}
          className={styles.multiPageContainer}
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: showHorizontalRulers ? 'center' : 'stretch',
            width: '100%',
            minHeight: showHorizontalRulers ? undefined : '100%',
            position: 'relative',
          }}
        >
          {topSpacerHeight > 0 ? (
            <div aria-hidden style={{ height: topSpacerHeight, flexShrink: 0 }} />
          ) : null}
          {pageRows}
          {bottomSpacerHeight > 0 ? (
            <div aria-hidden style={{ height: bottomSpacerHeight, flexShrink: 0 }} />
          ) : null}
        </div>
      </div>
    </div>
  )
})
