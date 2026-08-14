import { useState } from 'react'

import type { Board as BoardData, Card, List } from '../api'
import { Button } from './ui'

interface Props {
  board: BoardData
  onAddList: (title: string) => Promise<void>
  onRenameList: (id: string, title: string) => Promise<void>
  onDeleteList: (id: string) => Promise<void>
  onAddCard: (listId: string, title: string) => Promise<void>
  onMoveCard: (cardId: string, listId: string, index: number) => Promise<void>
  onOpenCard: (card: Card) => void
  briefedCardIds: Set<string>
}

interface DragTarget {
  listId: string
  index: number
}

export default function Board({
  board,
  onAddList,
  onRenameList,
  onDeleteList,
  onAddCard,
  onMoveCard,
  onOpenCard,
  briefedCardIds,
}: Props) {
  const [dragging, setDragging] = useState<Card | null>(null)
  const [target, setTarget] = useState<DragTarget | null>(null)
  const [addingList, setAddingList] = useState(false)
  const [newListTitle, setNewListTitle] = useState('')

  async function drop() {
    if (dragging && target) {
      const current = board.lists.find((list) => list.id === dragging.list_id)
      const currentIndex = current?.cards.findIndex((card) => card.id === dragging.id) ?? -1
      const unchanged = dragging.list_id === target.listId && currentIndex === target.index
      if (!unchanged) await onMoveCard(dragging.id, target.listId, target.index)
    }
    setDragging(null)
    setTarget(null)
  }

  return (
    <div className="scroll-thin flex h-full items-start gap-4 overflow-x-auto px-4 pt-4 pb-6 sm:px-6">
      {board.lists.map((list) => (
        <Column
          key={list.id}
          list={list}
          dragging={dragging}
          target={target}
          setTarget={setTarget}
          onDragStartCard={setDragging}
          onDrop={drop}
          onRename={onRenameList}
          onDelete={onDeleteList}
          onAddCard={onAddCard}
          onOpenCard={onOpenCard}
          briefedCardIds={briefedCardIds}
        />
      ))}

      <div className="w-72 shrink-0">
        {addingList ? (
          <form
            className="rounded-xl bg-slate-900/70 p-2.5 ring-1 ring-inset ring-white/10"
            onSubmit={async (event) => {
              event.preventDefault()
              const title = newListTitle.trim()
              if (!title) return
              setNewListTitle('')
              setAddingList(false)
              await onAddList(title)
            }}
          >
            <input
              autoFocus
              value={newListTitle}
              onChange={(event) => setNewListTitle(event.target.value)}
              onBlur={() => !newListTitle.trim() && setAddingList(false)}
              placeholder="List name"
              className="w-full rounded-lg bg-slate-950/60 px-2.5 py-1.5 text-sm outline-none ring-1 ring-inset ring-white/10 placeholder:text-slate-500 focus:ring-sky-400/50"
            />
            <div className="mt-2 flex gap-1.5">
              <Button type="submit" variant="primary">
                Add list
              </Button>
              <Button variant="ghost" onClick={() => setAddingList(false)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <button
            onClick={() => setAddingList(true)}
            className="w-full rounded-xl bg-white/5 px-3 py-2.5 text-left text-sm text-slate-300 ring-1 ring-inset ring-white/10 transition hover:bg-white/10"
          >
            + Add another list
          </button>
        )}
      </div>
    </div>
  )
}

function Column({
  list,
  dragging,
  target,
  setTarget,
  onDragStartCard,
  onDrop,
  onRename,
  onDelete,
  onAddCard,
  onOpenCard,
  briefedCardIds,
}: {
  list: List
  dragging: Card | null
  target: DragTarget | null
  setTarget: (target: DragTarget | null) => void
  onDragStartCard: (card: Card) => void
  onDrop: () => void
  onRename: (id: string, title: string) => Promise<void>
  onDelete: (id: string) => Promise<void>
  onAddCard: (listId: string, title: string) => Promise<void>
  onOpenCard: (card: Card) => void
  briefedCardIds: Set<string>
}) {
  const [editingTitle, setEditingTitle] = useState(false)
  const [title, setTitle] = useState(list.title)
  const [composing, setComposing] = useState(false)
  const [draft, setDraft] = useState('')

  const showPlaceholderAt = (index: number) =>
    dragging !== null && target?.listId === list.id && target.index === index

  return (
    <section
      className="flex max-h-full w-72 shrink-0 flex-col rounded-xl bg-slate-900/60 ring-1 ring-inset ring-white/10 backdrop-blur-sm"
      onDragOver={(event) => {
        event.preventDefault()
        if (dragging && !target) setTarget({ listId: list.id, index: list.cards.length })
      }}
      onDrop={(event) => {
        event.preventDefault()
        onDrop()
      }}
    >
      <header className="flex items-center gap-2 px-3 pt-3 pb-2">
        {editingTitle ? (
          <input
            autoFocus
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onBlur={async () => {
              setEditingTitle(false)
              if (title.trim() && title.trim() !== list.title) await onRename(list.id, title.trim())
              else setTitle(list.title)
            }}
            onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
            className="w-full rounded-md bg-slate-950/60 px-2 py-1 text-sm font-semibold outline-none ring-1 ring-inset ring-sky-400/50"
          />
        ) : (
          <button
            onClick={() => setEditingTitle(true)}
            className="flex-1 truncate text-left text-sm font-semibold text-slate-100"
            title="Rename list"
          >
            {list.title}
          </button>
        )}
        <span className="rounded-md bg-white/5 px-1.5 py-0.5 text-[11px] text-slate-400">
          {list.cards.length}
        </span>
        <button
          onClick={() => {
            if (confirm(`Delete "${list.title}" and its cards?`)) void onDelete(list.id)
          }}
          className="rounded-md px-1 text-slate-500 transition hover:bg-rose-500/10 hover:text-rose-300"
          title="Delete list"
        >
          ×
        </button>
      </header>

      <div className="scroll-thin flex-1 space-y-2 overflow-y-auto px-2 pb-2">
        {list.cards.map((card, index) => (
          <div key={card.id}>
            <DropSlot active={showPlaceholderAt(index)} />
            <article
              draggable
              onDragStart={() => onDragStartCard(card)}
              onDragEnd={() => setTarget(null)}
              onDragOver={(event) => {
                event.preventDefault()
                event.stopPropagation()
                const box = event.currentTarget.getBoundingClientRect()
                const after = event.clientY > box.top + box.height / 2
                setTarget({ listId: list.id, index: after ? index + 1 : index })
              }}
              onClick={() => onOpenCard(card)}
              className={`group cursor-pointer rounded-lg bg-slate-800/80 p-2.5 shadow-sm ring-1 ring-inset ring-white/5 transition hover:ring-sky-400/40 ${
                dragging?.id === card.id ? 'opacity-40' : ''
              }`}
            >
              <p className="text-sm leading-snug text-slate-100">{card.title}</p>
              {(card.description || card.engine_ref || briefedCardIds.has(card.id)) && (
                <div className="mt-1.5 flex items-center gap-2 text-[11px] text-slate-400">
                  {card.description ? <span title="Has a description">≡</span> : null}
                  {card.engine_ref ? (
                    <span className="truncate rounded bg-violet-500/10 px-1.5 py-0.5 font-mono text-violet-300">
                      {card.engine_ref}
                    </span>
                  ) : null}
                </div>
              )}
            </article>
          </div>
        ))}
        <DropSlot active={showPlaceholderAt(list.cards.length)} />

        {composing ? (
          <form
            onSubmit={async (event) => {
              event.preventDefault()
              const value = draft.trim()
              if (!value) return
              setDraft('')
              await onAddCard(list.id, value)
            }}
          >
            <textarea
              autoFocus
              rows={2}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  event.currentTarget.form?.requestSubmit()
                }
                if (event.key === 'Escape') setComposing(false)
              }}
              placeholder="What needs doing?"
              className="w-full resize-none rounded-lg bg-slate-950/60 p-2.5 text-sm outline-none ring-1 ring-inset ring-white/10 placeholder:text-slate-500 focus:ring-sky-400/50"
            />
            <div className="mt-1.5 flex gap-1.5">
              <Button type="submit" variant="primary">
                Add card
              </Button>
              <Button variant="ghost" onClick={() => setComposing(false)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <button
            onClick={() => setComposing(true)}
            className="w-full rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-400 transition hover:bg-white/5 hover:text-slate-200"
          >
            + Add a card
          </button>
        )}
      </div>
    </section>
  )
}

function DropSlot({ active }: { active: boolean }) {
  return (
    <div
      className={`overflow-hidden rounded-lg border border-dashed border-sky-400/60 bg-sky-400/5 transition-all ${
        active ? 'my-1.5 h-9 opacity-100' : 'h-0 border-0 opacity-0'
      }`}
    />
  )
}
