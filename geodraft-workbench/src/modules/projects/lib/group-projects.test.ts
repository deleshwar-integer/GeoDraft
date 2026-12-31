import { expect, it } from 'vitest';
import type { ProjectSummary } from '../../../../shared/projects/project-api';
import { groupProjects } from './group-projects';

const project = (name: string, access: ProjectSummary['access'], member: boolean, visibility: ProjectSummary['visibility']): ProjectSummary =>
  ({ id: name, name, access, member, visibility, number: '', client: '', location: '', description: '', archived: false, personal: false, owners: [], drawings: [] });

it('puts every project in one list and leaves out empty lists', () => {
  const groups = groupProjects([project('mine', 'owner', true, 'team'), project('shared', 'editor', true, 'private'),
    project('team', 'viewer', false, 'team'), project('other', 'owner', false, 'private')]);
  expect(groups.map(({ title, items }) => [title, items.map(item => item.name)])).toEqual([
    ['My projects', ['mine']], ['Shared with me', ['shared']], ['Team projects', ['team']], ['Other private projects (admin)', ['other']]]);
  expect(groupProjects([])).toEqual([]);
});
