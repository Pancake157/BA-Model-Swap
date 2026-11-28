'use client';

import { useMemo, useState } from 'react';
import { matchesSearch, type LibraryEntry } from '@/lib/library';

type Target = 'model' | 'motion' | 'both';
const PAGE = 48;

export function Library({
  entries, model, motion, onPick,
}: {
  entries: LibraryEntry[];
  model: string;
  motion: string;
  onPick: (id: string, target: Target) => void;
}) {
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<Target>('model');
  const [shown, setShown] = useState(PAGE);

  const filtered = useMemo(() => entries.filter((e) => matchesSearch(e, query)), [entries, query]);
  const visible = filtered.slice(0, shown);

  const input: React.CSSProperties = { padding: 6, background: '#1b1f2a', color: 'inherit', border: '1px solid #3a4157', borderRadius: 6, width: '100%', boxSizing: 'border-box' };

  return (
    <>
      <div style={{ display: 'flex', gap: 6 }}>
        <input
          style={input} type="search" placeholder={`Search ${entries.length} model${entries.length === 1 ? '' : 's'}…`}
          aria-label="Search models" value={query}
          onChange={(e) => { setQuery(e.target.value); setShown(PAGE); }}
        />
        <button
          title="Pick a random model" aria-label="Random model" disabled={!filtered.length}
          style={{ ...input, width: 40, cursor: 'pointer' }}
          onClick={() => onPick(filtered[Math.floor(Math.random() * filtered.length)].id, target)}
        >🎲</button>
      </div>
      <div style={{ display: 'flex', gap: 10, fontSize: 12, color: '#9aa4b8' }} role="radiogroup" aria-label="Pick for">
        <span>Pick for:</span>
        {(['model', 'motion', 'both'] as Target[]).map((t) => (
          <label key={t} style={{ display: 'flex', gap: 3, alignItems: 'center', cursor: 'pointer' }}>
            <input type="radio" name="pickfor" checked={target === t} onChange={() => setTarget(t)} /> {t}
          </label>
        ))}
      </div>
      {entries.length === 0 ? (
        <div style={{ fontSize: 12, color: '#9aa4b8' }}>The library is empty. Add models with the button above.</div>
      ) : filtered.length === 0 ? (
        <div style={{ fontSize: 12, color: '#9aa4b8' }}>No matches.</div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
          {visible.map((e) => {
            const isModel = e.id === model, isMotion = e.id === motion;
            return (
              <button
                key={e.id} title={e.label} onClick={() => onPick(e.id, target)}
                style={{
                  padding: 4, background: '#1b1f2a', color: 'inherit', cursor: 'pointer', borderRadius: 6, fontSize: 11,
                  border: `2px solid ${isModel ? '#3b82f6' : isMotion ? '#e0a030' : '#3a4157'}`,
                  display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, minWidth: 0,
                }}
              >
                {e.icon ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={e.icon} alt="" loading="lazy" width={56} height={56} style={{ objectFit: 'cover', borderRadius: 4, background: '#2a3042' }} />
                ) : (
                  <div style={{ width: 56, height: 56, borderRadius: 4, background: '#2a3042', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22, color: '#9aa4b8' }}>
                    {e.label.trim().charAt(0).toUpperCase()}
                  </div>
                )}
                <span style={{ width: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.label}</span>
              </button>
            );
          })}
        </div>
      )}
      {filtered.length > shown && (
        <button style={{ ...input, cursor: 'pointer' }} onClick={() => setShown((s) => s + PAGE)}>
          Show more ({filtered.length - shown} left)
        </button>
      )}
      <div style={{ fontSize: 11, color: '#7a859b' }}>Blue border = model, orange = motion source.</div>
    </>
  );
}
