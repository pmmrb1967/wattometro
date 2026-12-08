// SPDX-License-Identifier: AGPL-3.0-or-later
import { createBrowserRouter, Navigate } from 'react-router';
import { Appliances } from './Appliances';
import { EquipmentPage } from './Equipment';
import { AppShell } from './AppShell';
import { Calibrate } from './Calibrate';
import { WithChat } from './ChatDock';
import { Consumption } from './Consumption';
import { Home } from './Home';
import { Power } from './Power';
import { Tariffs } from './Tariffs';
import { Quality } from './Quality';
import { Report } from './Report';
import { Settings } from './Settings';
import { ShellySetup } from './ShellySetup';

export const router = createBrowserRouter([
  {
    element: <AppShell />,
    children: [
      {
        // The chat (ChatDock) on every page; "/perguntar" opens it.
        element: <WithChat />,
        children: [
          { index: true, element: <Home /> },
          { path: 'consumo', element: <Consumption /> },
          { path: 'consumo/relatorio', element: <Report /> },
          { path: 'consumo/calibrar', element: <Calibrate /> },
          { path: 'consumo/aparelhos', element: <Appliances /> },
          { path: 'equipamentos', element: <EquipmentPage /> },
          { path: 'potencia', element: <Power /> },
          { path: 'potencia/picos', element: <Power view="peaks" /> },
          { path: 'potencia/corte', element: <Power view="trip" /> },
          { path: 'tarifarios', element: <Tariffs /> },
          { path: 'tarifarios/horas', element: <Tariffs view="hours" /> },
          { path: 'tarifarios/simular', element: <Tariffs view="simulate" /> },
          { path: 'qualidade', element: <Quality /> },
          { path: 'perguntar', element: <Navigate to="/" replace /> },
          { path: 'definicoes', element: <Settings /> },
          { path: 'definicoes/instalar-shelly', element: <ShellySetup /> },
          { path: '*', element: <Navigate to="/" replace /> },
        ],
      },
    ],
  },
]);
