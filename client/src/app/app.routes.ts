import { Routes } from '@angular/router';
import { App } from './app';
import { LoginPage } from './auth/login-page';
import { ProfilePage } from './profile/profile-page';
import { guestOnly, requiresSession } from './auth/session';
import { ChannelsPage } from './channels/channels-page';
import { ClashList } from './clash/clash-list';
import { DashboardPage } from './dashboard/dashboard-page';
import { DrawPage } from './draw/draw-page';
import { HistoryPage } from './history/history-page';
import { PlayerPage } from './player/player-page';
import { VideosPage } from './videos/videos-page';

const pageTitle = (label: string) => `${label} · TubePick`;

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
  { path: 'login', component: LoginPage, title: pageTitle('Connexion'), canActivate: [guestOnly] },
  { path: 'register', pathMatch: 'full', redirectTo: 'login' },
  {
    path: '',
    component: App,
    canActivate: [requiresSession],
    children: [
      { path: 'profile', component: ProfilePage, title: pageTitle('Mon profil') },
      { path: 'profile/:id', component: ClashList, title: pageTitle('Profil Clash') },
      {
        path: 'clash',
        loadComponent: () => import('./clash/clash-page').then((m) => m.ClashPage),
        title: pageTitle('Clash'),
      },
      { path: 'dashboard', component: DashboardPage, title: pageTitle('Vue d’ensemble') },
      { path: 'channels', component: ChannelsPage, title: pageTitle('Chaînes') },
      { path: 'draw', component: DrawPage, title: pageTitle('Tirage au sort') },
      { path: 'videos', component: VideosPage, title: pageTitle('Toutes les vidéos') },
      { path: 'history', component: HistoryPage, title: pageTitle('Historique') },
      { path: 'player/:id', component: PlayerPage, title: pageTitle('Lecture vidéo') },
    ],
  },
  { path: '**', redirectTo: 'dashboard' },
];
