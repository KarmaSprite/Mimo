import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { createRoot } from 'react-dom/client';
import { MainWindow, QuickWindow } from './windows';
import './styles.css';
import './navigation.css';

const desktop = isTauri();
const quick = desktop && getCurrentWindow().label === 'quick';
const container = document.getElementById('root');
if (!container) throw new Error('找不到 DeskPlan 界面容器。');

if (quick) document.title = 'DeskPlan 快记';
createRoot(container).render(quick ? <QuickWindow /> : <MainWindow desktop={desktop} />);
