import { connectPrefs } from './portable';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { createRoot } from 'react-dom/client';
import { MainWindow, QuickWindow } from './windows';
import { ContextMenu } from './ContextMenu';
import './styles.css';
import './navigation.css';
import './glass.css';
import './planner.css';
import './controls.css';
import './resident.css';
import { Frame } from './Frame';
import './desktop.css';
import './experience.css';
import './desk.css';
import './time-field.css';
import './secondary.css';
import './quiet.css';
import './daily.css';
import './interaction.css';
import './pageMotion.css';
import './finishing.css';
import { connectResident } from './resident';

const desktop = isTauri();
const quick = desktop && getCurrentWindow().label === 'quick';
const container = document.getElementById('root');
if (!container) throw new Error('找不到 mimo 界面容器。');

if (quick) document.title = 'Mimo · 桌面';
if (desktop) {
  document.documentElement.classList.add(quick ? 'acrylic' : 'workspace');
  connectResident();
}
const root = createRoot(container);
function render() {
  root.render(<>
  {quick ? <QuickWindow initialMode="capsule" /> : <><MainWindow desktop={desktop} />{desktop && <Frame />}</>}
  {desktop && <ContextMenu />}
  </>);
}
if (desktop && !quick) void connectPrefs().then(render);
else render();
