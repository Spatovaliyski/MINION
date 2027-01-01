import { LINK_ENABLED } from '@orc/contracts';
import type { RouteObject } from 'react-router';
import { paths } from 'utils/paths';
import { Settings } from '.';
import { Accounts } from './components/Accounts';
import { Agents } from './components/Agents';
import { Computer } from './components/Computer';
import { General } from './components/General';
import { HomeNetwork } from './components/HomeNetwork';
import { LinkedComputers } from './components/LinkedComputers';
import { Phone } from './components/Phone';
import { SharedNotes } from './components/SharedNotes';

const route: RouteObject[] = [
  {
    path: paths.settings,
    element: <Settings />,
    children: [
      { index: true, element: <General /> },
      { path: paths.agents, element: <Agents /> },
      { path: paths.accounts, element: <Accounts /> },
      { path: paths.notes(null), element: <SharedNotes /> },
      { path: paths.phoneSettings, element: <Phone /> },
      { path: paths.homeNetworkSettings, element: <HomeNetwork /> },
      ...(LINK_ENABLED ? [{ path: paths.linkedSettings, element: <LinkedComputers /> }] : []),
      { path: paths.computerSettings, element: <Computer /> },
    ],
  },
];

export default route;
