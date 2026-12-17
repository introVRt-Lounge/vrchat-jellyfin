import React, { useEffect, useState } from 'react';

interface WantRow {
  id: string;
  title: string;
  artist: string | null;
  year: number | null;
  status: string;
  eta: string;
}

function AlbumWantShelf() {
  const [rows, setRows] = useState<WantRow[]>([]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch('/api/album-requests');
        if (!res.ok) return;
        const data = await res.json();
        const next = Array.isArray(data.requests) ? (data.requests as WantRow[]) : [];
        if (!cancelled) setRows(next);
      } catch {
        // Coming-soon shelf is optional UI.
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  if (rows.length === 0) return null;

  return (
    <div className="mt-10 pt-6 border-t border-gray-800">
      <h2 className="text-sm font-medium text-gray-300 mb-3">Coming soon</h2>
      <ul className="space-y-2">
        {rows.map((row) => (
          <li key={row.id} className="text-sm text-gray-400">
            <span className="text-gray-200">{row.title}</span>
            {row.artist ? ` · ${row.artist}` : ''}
            {row.year ? ` · ${row.year}` : ''}
            <span
              className={
                row.status === 'available' ? 'text-emerald-400' : 'text-gray-500'
              }
            >
              {' '}
              · {row.status === 'available' ? 'ready' : row.eta || row.status}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default AlbumWantShelf;
