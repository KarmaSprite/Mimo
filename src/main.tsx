import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { createRoot } from 'react-dom/client';
import { MainWindow, QuickWindow } from './windows';
import './styles.css';
import './navigation.css';
import './glass.css';
import './planner.css';
import './controls.css';

const desktop = isTauri();
const quick = desktop && getCurrentWindow().label === 'quick';
const container = document.getElementById('root');
if (!container) throw new Error('找不到 mimo 界面容器。');

if (quick) document.title = 'mimo 快记';
else if (desktop) document.documentElement.classList.add('acrylic');
createRoot(container).render(quick ? <QuickWindow /> : <MainWindow desktop={desktop} />);
