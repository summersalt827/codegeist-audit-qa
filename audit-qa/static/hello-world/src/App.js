import React, { useState } from 'react';
import { invoke } from '@forge/bridge';

function App() {
  const [question, setQuestion] = useState('');
  const [output, setOutput] = useState(null);
  const [busy, setBusy] = useState(null);

  async function run(name, payload) {
    setBusy(name);
    setOutput(null);
    try {
      const res = await invoke(name, payload);
      setOutput(res);
    } catch (err) {
      setOutput({ invokeError: String(err) });
    }
    setBusy(null);
  }

  return (
    <div style={{ fontFamily: 'monospace', fontSize: 12, padding: 16 }}>
      <h3>Audit QA — debug panel</h3>
      <div>
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="question / CQL text"
          style={{ width: 400, padding: 4 }}
        />
      </div>
      <div style={{ marginTop: 8 }}>
        <button disabled={busy} onClick={() => run('searchPages', { question, limit: 10 })}>
          searchPages
        </button>{' '}
        <button disabled={busy} onClick={() => run('getContext', { question })}>
          getContext
        </button>
      </div>
      <div style={{ marginTop: 8, color: busy ? '#c2410c' : '#666' }}>
        {busy ? `running ${busy}...` : 'idle'}
      </div>
      <pre
        style={{
          marginTop: 8,
          maxHeight: 500,
          overflow: 'auto',
          background: '#f5f5f4',
          padding: 8,
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-all',
        }}
      >
        {output ? JSON.stringify(output, null, 2) : '(no result)'}
      </pre>
    </div>
  );
}

export default App;
