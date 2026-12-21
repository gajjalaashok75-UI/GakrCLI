import { Routes, Route } from 'react-router-dom'
import Layout from './components/Layout'
import Home from './pages/Home'
import NotFound from './pages/NotFound'
import DocsHome from './pages/docs/DocsHome'
import Installation from './pages/docs/Installation'
import Quickstart from './pages/docs/Quickstart'
import Providers from './pages/docs/Providers'
import SlashCommands from './pages/docs/SlashCommands'
import Tools from './pages/docs/Tools'
import Agents from './pages/docs/Agents'
import CliReference from './pages/docs/CliReference'
import Configuration from './pages/docs/Configuration'
import Keybindings from './pages/docs/Keybindings'
import Skills from './pages/docs/Skills'
import GakrCLIInChrome from './pages/docs/GakrCLIInChrome'
import CodeMode from './pages/docs/CodeMode'
import VSCodeExtension from './pages/docs/VSCodeExtension'
import GitHubActions from './pages/docs/GitHubActions'
import MessagingGateway from './pages/docs/MessagingGateway'

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Home />} />
        <Route path="/docs/" element={<DocsHome />} />
        <Route path="/docs/installation/" element={<Installation />} />
        <Route path="/docs/quickstart/" element={<Quickstart />} />
        <Route path="/docs/providers/" element={<Providers />} />
        <Route path="/docs/slash-commands/" element={<SlashCommands />} />
        <Route path="/docs/tools/" element={<Tools />} />
        <Route path="/docs/agents/" element={<Agents />} />
        <Route path="/docs/cli-reference/" element={<CliReference />} />
        <Route path="/docs/configuration/" element={<Configuration />} />
        <Route path="/docs/keybindings/" element={<Keybindings />} />
        <Route path="/docs/skills/" element={<Skills />} />
        <Route path="/docs/gakrcli-in-chrome/" element={<GakrCLIInChrome />} />
        <Route path="/docs/code-mode/" element={<CodeMode />} />
        <Route path="/docs/vscode-extension/" element={<VSCodeExtension />} />
        <Route path="/docs/github-actions/" element={<GitHubActions />} />
        <Route path="/docs/messaging-gateway/" element={<MessagingGateway />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  )
}
