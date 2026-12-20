import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { LuCheck, LuChevronDown } from 'react-icons/lu'
import type { Category } from '../api/wiki'

export default function CategorySelect({ categories: choices, defaultValue }: {
  categories: Category[]; defaultValue?: number
}) {
  const categories = [{ id: 0, name: '未分类' }, ...choices]
  const id = useId()
  const list = useRef<HTMLDivElement>(null)
  const [value, setValue] = useState(defaultValue)
  const selected = Math.max(0, categories.findIndex(c => c.id === value))
  const current = categories[selected]
  const [active, setActive] = useState<number>()

  useEffect(() => {
    if (active === undefined) return
    // beforetoggle runs while the list is still hidden.
    const frame = requestAnimationFrame(() => list.current?.children[active]?.scrollIntoView({ block: 'nearest' }))
    return () => cancelAnimationFrame(frame)
  }, [active])

  function choose(category: { id: number }) {
    setValue(category.id)
    list.current?.hidePopover()
  }

  function navigate(e: KeyboardEvent<HTMLButtonElement>) {
    if (active === undefined) {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      e.preventDefault()
      e.currentTarget.click()
      return
    }
    switch (e.key) {
      case 'ArrowDown': setActive(Math.min(active + 1, categories.length - 1)); break
      case 'ArrowUp': setActive(Math.max(active - 1, 0)); break
      case 'Home': setActive(0); break
      case 'End': setActive(categories.length - 1); break
      case 'Enter': case ' ': choose(categories[active]); break
      case 'Tab': list.current?.hidePopover(); return
      default: return
    }
    e.preventDefault()
  }

  return <div className="category-select">
    <label>
      <span id={id}>所属分类</span>
      <button type="button" role="combobox" aria-labelledby={id} aria-controls={id + '-list'}
        aria-expanded={active !== undefined}
        aria-activedescendant={active === undefined ? undefined : id + '-' + active}
        popoverTarget={id + '-list'} onKeyDown={navigate}>
        <span>{current.name}</span><LuChevronDown aria-hidden />
      </button>
    </label>
    <input type="hidden" name="category" value={current.id} />
    <div ref={list} id={id + '-list'} popover="auto" role="listbox" aria-labelledby={id}
      onBeforeToggle={e => setActive(e.newState === 'open' ? selected : undefined)}
      onMouseDown={e => e.preventDefault()}>
      {categories.map((c, i) => <div key={c.id} id={id + '-' + i} role="option"
        aria-selected={i === selected} data-active={i === active} onClick={() => choose(c)}>
        {c.name}{i === selected && <LuCheck aria-hidden />}
      </div>)}
    </div>
  </div>
}
