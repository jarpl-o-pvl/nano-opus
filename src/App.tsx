import { useEffect, useState } from 'react';
import { Analytics } from './components/Analytics';
import { CameraStage } from './components/CameraStage';
import { HandwritingPanels } from './components/HandwritingPanels';
import { TopBar } from './components/TopBar';
import type { CharSlot, EditState } from './types';
import { usePenMotion } from './hooks/usePenMotion';

export default function App() {
  const { snapshot, videoRef, canvasRef, actions, getStrokes, getActiveStroke } = usePenMotion();
  const [editing, setEditing] = useState<EditState | null>(null);

  // If RESET or a new START clears the slots, close the inline editor.
  useEffect(() => {
    if (editing && !snapshot.slots.some((slot) => slot.id === editing.id && slot.status === 'done')) {
      setEditing(null);
    }
  }, [editing, snapshot.slots]);

  const startEdit = (slot: CharSlot) => {
    if (slot.isSpace || slot.status !== 'done') return;
    setEditing({ id: slot.id, value: slot.text });
  };
  const cancelEdit = () => setEditing(null);
  const saveEdit = () => {
    if (!editing) return;
    actions.correctSlot(editing.id, editing.value);
    setEditing(null);
  };

  return (
    <div className="app-shell">
      <TopBar snapshot={snapshot} actions={actions} />
      <main className="app-main">
        <CameraStage
          snapshot={snapshot}
          videoRef={videoRef}
          canvasRef={canvasRef}
          actions={actions}
        />
        <HandwritingPanels
          snapshot={snapshot}
          getStrokes={getStrokes}
          getActiveStroke={getActiveStroke}
          onClear={actions.reset}
        />
        <Analytics
          snapshot={snapshot}
          editing={editing}
          onStartEdit={startEdit}
          onEditValue={(value) => setEditing((prev) => (prev ? { ...prev, value } : prev))}
          onSaveEdit={saveEdit}
          onCancelEdit={cancelEdit}
        />
      </main>
    </div>
  );
}
