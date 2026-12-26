import { Routes } from '@angular/router';
import { ChannelsPage } from './channels-page';
import { DashboardPage } from './dashboard-page';
import { DrawPage } from './draw-page';
import { HistoryPage } from './history-page';
import { PlayerPage } from './player-page';
import { VideosPage } from './videos-page';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
  { path: 'dashboard', component: DashboardPage, title: 'Vue d’ensemble' },
  { path: 'channels', component: ChannelsPage, title: 'Chaînes' },
  { path: 'draw', component: DrawPage, title: 'Tirage au sort' },
  { path: 'videos', component: VideosPage, title: 'Toutes les vidéos' },
  { path: 'history', component: HistoryPage, title: 'Historique' },
  { path: 'player/:id', component: PlayerPage, title: 'Lecture vidéo' },
  { path: '**', redirectTo: 'dashboard' },
];
