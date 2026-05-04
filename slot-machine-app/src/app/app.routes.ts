import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', loadComponent: () => import('./slot-machine/slot-machine.component').then(m => m.SlotMachineComponent) },
  { path: '**', redirectTo: '' }
];
