import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  searchKeymap,
  SearchQuery,
  selectMatches,
  setSearchQuery,
} from '@codemirror/search'
import { runScopeHandlers, type Command, type EditorView, type Panel } from '@codemirror/view'

let nextPanelId = 0
const panels = new WeakMap<EditorView, { focusSearch(): void; escape(): boolean }>()

export const sourceSearchKeymap = searchKeymap.map((binding) => {
  if (binding.run === openSearchPanel) {
    return {
      ...binding,
      run(view: EditorView) {
        if (!panels.has(view)) openSearchPanel(view)
        panels.get(view)?.focusSearch()
        return true
      },
    }
  }
  if (binding.run === closeSearchPanel) {
    return { ...binding, run: (view: EditorView) => panels.get(view)?.escape() ?? false }
  }
  return binding
})

export function createSourceSearchPanel(view: EditorView): Panel {
  const document = view.dom.ownerDocument
  const dom = document.createElement('div')
  dom.className = 'source-search-panel'
  dom.setAttribute('role', 'search')
  dom.setAttribute('aria-label', '查找与替换')

  const panelId = ++nextPanelId
  const searchRow = document.createElement('div')
  searchRow.className = 'source-search-row'
  const replaceRow = document.createElement('div')
  replaceRow.className = 'source-search-row source-search-replace-row'
  replaceRow.id = `wiki-source-search-replace-${panelId}`
  const navigation = document.createElement('div')
  navigation.className = 'source-search-nav'
  const options = document.createElement('div')
  options.className = 'source-search-options'
  options.id = `wiki-source-search-options-${panelId}`
  options.hidden = true

  const narrowViewport = document.defaultView?.matchMedia('(max-width: 62rem)')
  const composing = new Set<HTMLInputElement>()
  let hasDisclosurePreference = false
  let replaceExpanded = !narrowViewport?.matches

  function createInput(name: 'search' | 'replace', label: string) {
    const input = document.createElement('input')
    input.className = 'source-search-input'
    input.name = name
    input.placeholder = label
    input.setAttribute('aria-label', label)
    input.setAttribute('form', '')
    input.autocapitalize = 'off'
    input.autocomplete = 'off'
    input.spellcheck = false
    input.enterKeyHint = name === 'search' ? 'search' : 'go'
    input.addEventListener('compositionstart', () => composing.add(input))
    input.addEventListener('compositionend', () => {
      composing.delete(input)
      commitQuery()
    })
    input.addEventListener('input', (event) => {
      if (!composing.has(input) && !(event as InputEvent).isComposing) commitQuery()
    })
    return input
  }

  function createButton(label: string, click: () => void, icon?: 'search' | 'previous' | 'next' | 'options' | 'replace-toggle') {
    const button = document.createElement('button')
    button.className = 'source-search-button'
    button.type = 'button'
    if (icon) {
      button.classList.add('source-search-icon-button')
      button.dataset.icon = icon
      button.setAttribute('aria-label', label)
      button.title = label
    } else {
      button.textContent = label
    }
    button.addEventListener('click', click)
    return button
  }

  function createOption(labelText: string) {
    const label = document.createElement('label')
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.setAttribute('form', '')
    input.addEventListener('change', commitQuery)
    label.append(input, labelText)
    options.append(label)
    return input
  }

  const searchInput = createInput('search', '查找')
  searchInput.setAttribute('main-field', 'true')
  const replaceInput = createInput('replace', '替换')
  const findNextMatch = () => run(findNext)
  const search = createButton('查找下一处', findNextMatch, 'search')
  const previous = createButton('上一个匹配项', () => run(findPrevious), 'previous')
  const next = createButton('下一个匹配项', findNextMatch, 'next')
  const toggleOptions = createButton('查找选项', () => {
    options.hidden = !options.hidden
    toggleOptions.setAttribute('aria-expanded', String(!options.hidden))
  }, 'options')
  toggleOptions.setAttribute('aria-expanded', 'false')
  toggleOptions.setAttribute('aria-controls', options.id)
  const toggleReplace = createButton('展开替换', () => {
    hasDisclosurePreference = true
    replaceExpanded = !replaceExpanded
    syncDisclosure()
    if (replaceExpanded) replaceInput.focus()
    else toggleReplace.focus({ preventScroll: true })
  }, 'replace-toggle')
  toggleReplace.setAttribute('aria-controls', replaceRow.id)
  const replace = createButton('替换', () => run(replaceNext))
  const replaceEverything = createButton('全部替换', () => run(replaceAll))
  replaceEverything.classList.add('source-search-primary')
  const caseSensitive = createOption('区分大小写')
  const regexp = createOption('正则表达式')
  const wholeWord = createOption('全词匹配')
  const select = createButton('全选匹配项', () => run(selectMatches))

  const searchActions = document.createElement('div')
  searchActions.className = 'source-search-actions'
  const replaceActions = document.createElement('div')
  replaceActions.className = 'source-search-actions'
  navigation.append(previous, next)
  searchActions.append(search, navigation, toggleOptions, toggleReplace)
  replaceActions.append(replace, replaceEverything)
  searchRow.append(searchInput, searchActions)
  replaceRow.append(replaceInput, replaceActions)
  options.append(select)
  dom.append(searchRow, replaceRow, options)

  function syncDisclosure() {
    const readOnly = view.state.readOnly
    const expanded = replaceExpanded && !readOnly
    const label = expanded ? '折叠替换' : '展开替换'
    replaceRow.hidden = !expanded
    toggleReplace.hidden = readOnly
    toggleReplace.setAttribute('aria-expanded', String(expanded))
    toggleReplace.setAttribute('aria-label', label)
    toggleReplace.title = label
  }

  function focusSearch() {
    searchInput.focus()
    searchInput.select()
  }

  function escape() {
    const panelHasFocus = dom.contains(view.root.activeElement)
    const wasExpanded = !replaceRow.hidden
    if (wasExpanded) {
      hasDisclosurePreference = true
      replaceExpanded = false
      syncDisclosure()
    }
    if (panelHasFocus) view.focus()
    return panelHasFocus || wasExpanded
  }

  function syncViewport() {
    if (hasDisclosurePreference) return
    const focusInReplace = replaceRow.contains(view.root.activeElement)
    replaceExpanded = !narrowViewport?.matches
    syncDisclosure()
    if (replaceRow.hidden && focusInReplace) toggleReplace.focus({ preventScroll: true })
  }

  function commitQuery() {
    if (composing.size) return
    const current = getSearchQuery(view.state)
    const query = new SearchQuery({
      search: searchInput.value,
      replace: replaceInput.value,
      caseSensitive: caseSensitive.checked,
      regexp: regexp.checked,
      wholeWord: wholeWord.checked,
      literal: current.literal,
      test: current.test,
    })
    if (!query.eq(current)) view.dispatch({ effects: setSearchQuery.of(query) })
  }

  function run(command: Command) {
    if (composing.size) return
    commitQuery()
    if (getSearchQuery(view.state).valid) command(view)
  }

  function syncControls(query: SearchQuery, readOnly: boolean) {
    if (!composing.has(searchInput) && searchInput.value !== query.search) searchInput.value = query.search
    if (!composing.has(replaceInput) && replaceInput.value !== query.replace) replaceInput.value = query.replace
    caseSensitive.checked = query.caseSensitive
    regexp.checked = query.regexp
    wholeWord.checked = query.wholeWord

    const invalidPattern = query.regexp && Boolean(query.search) && !query.valid
    searchInput.setAttribute('aria-invalid', String(invalidPattern))
    searchInput.title = invalidPattern ? '正则表达式无效' : ''
    search.disabled = previous.disabled = next.disabled = select.disabled = !query.valid
    replace.disabled = replaceEverything.disabled = readOnly || !query.valid
  }

  dom.addEventListener('keydown', (event) => {
    if (composing.size || event.isComposing || event.keyCode === 229) return
    if (runScopeHandlers(view, event, 'search-panel')) {
      event.preventDefault()
      return
    }
    if (event.key !== 'Enter') return
    if (event.target === searchInput) {
      event.preventDefault()
      run(event.shiftKey ? findPrevious : findNext)
    } else if (event.target === replaceInput && !view.state.readOnly) {
      event.preventDefault()
      run(replaceNext)
    }
  })

  syncControls(getSearchQuery(view.state), view.state.readOnly)
  syncViewport()
  narrowViewport?.addEventListener('change', syncViewport)
  panels.set(view, { focusSearch, escape })

  return {
    dom,
    top: true,
    update({ state, startState }) {
      const query = getSearchQuery(state)
      if (query !== getSearchQuery(startState) || state.readOnly !== startState.readOnly) {
        syncControls(query, state.readOnly)
      }
      if (state.readOnly !== startState.readOnly) syncDisclosure()
    },
    destroy() {
      narrowViewport?.removeEventListener('change', syncViewport)
      panels.delete(view)
    },
  }
}
