import path from 'path';

// The panel's data/ folder and the agent's folder. Every runtime file the panel keeps (JSON stores, consent logs,
// the IYS email list) is found through these, so a panel started from another folder (a second release slot, a
// preview, a test) still reads and writes the same files when CREWIN_WEB_DATA_DIR / CREWINJOB_AGENT_DIR say where.
export const webDataDir = () => process.env.CREWIN_WEB_DATA_DIR || path.join(process.cwd(), 'data');
export const agentRoot = () => process.env.CREWINJOB_AGENT_DIR ? path.resolve(process.env.CREWINJOB_AGENT_DIR) : path.join(process.cwd(), '..', 'crewinjob-agent');
