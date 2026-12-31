import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { classifyHost, isMcpRequest, isToolName, LOCAL_HOST_NAME, mayCall, mcpTools, toolNames } from '../index.ts';

const sha = 'a'.repeat(40);

describe('isMcpRequest', () => {
  it('lets agents on this computer in', () => {
    expect(isMcpRequest({ host: '127.0.0.1:4317' })).toBe(true);
  });

  it.each([undefined, '', 'pc.example.ts.net', `${LOCAL_HOST_NAME}:4317`, '127.0.0.1.evil.com', '127.0.0.1:80@evil.com'])('refuses the host %s', host =>
    expect(isMcpRequest({ host })).toBe(false),
  );

  it('refuses web pages, which always send an Origin with a POST', () => {
    expect(isMcpRequest({ host: '127.0.0.1:4317', origin: 'http://127.0.0.1:4317' })).toBe(false);
  });

  it('shares no host with the routes of the web app', () => {
    expect(classifyHost('127.0.0.1:4317', ['pc.example.ts.net'])).toBeNull();
  });
});

describe('team tools', () => {
  it('gives each role the tools from the spec', () => {
    const lead = ['get_board', 'create_task', 'update_task', 'request_changes', 'approve_task', 'close_task', 'accept_report', 'ask_owner', 'answer_worker', 'get_diff'];
    const worker = ['ask_lead', 'report_progress', 'submit_result', 'save_handoff'];
    const both = ['get_task', 'search_project', 'save_note', 'search_notes'];
    expect(toolNames.filter(name => mayCall('lead', name)).sort()).toEqual([...lead, 'ask_role', ...both].sort());
    expect(toolNames.filter(name => mayCall('worker', name)).sort()).toEqual([...worker, 'ask_role', ...both].sort());
    // It reads and answers. Nothing here creates, changes or approves a task, or asks the next role.
    expect(toolNames.filter(name => mayCall('adviser', name)).sort()).toEqual(['get_board', 'get_diff', ...both].sort());
  });

  it('does not mistake object properties for tools', () => {
    expect(isToolName('get_board')).toBe(true);
    expect(isToolName('toString')).toBe(false);
  });

  it.each(toolNames)('%s can be described to an agent as a closed JSON object', name => {
    const schema = z.toJSONSchema(mcpTools[name].input, { io: 'input' });
    expect(schema).toMatchObject({ type: 'object', additionalProperties: false });
  });

  it('never accepts who is calling as an argument', () => {
    const input = { text: 'Reading the tests' };
    expect(mcpTools.report_progress.input.safeParse(input).success).toBe(true);
    expect(mcpTools.report_progress.input.safeParse({ ...input, sessionId: 's1' }).success).toBe(false);
  });

  it('does not create tasks for the lead', () => {
    const task = { title: 'Fix login', brief: 'b', acceptance: 'a', role: 'frontend' };
    expect(mcpTools.create_task.input.safeParse(task).success).toBe(true);
    expect(mcpTools.create_task.input.safeParse({ ...task, role: 'lead' }).success).toBe(false);
    expect(mcpTools.create_task.input.safeParse({ ...task, brief: '  ' }).success).toBe(false);
  });

  it('wants at least one change in update_task', () => {
    expect(mcpTools.update_task.input.safeParse({ taskId: 't1' }).success).toBe(false);
    expect(mcpTools.update_task.input.safeParse({ taskId: 't1', cancel: true }).success).toBe(true);
    expect(mcpTools.update_task.input.safeParse({ taskId: 't1', dependsOn: [] }).success).toBe(true);
    expect(mcpTools.update_task.input.safeParse({ taskId: 't1', acceptance: 'a' }).success).toBe(true);
  });

  it('takes a model for a task, and null to take it back later', () => {
    const task = { title: 'Fix login', brief: 'b', acceptance: 'a', role: 'frontend' };
    expect(mcpTools.create_task.input.parse({ ...task, model: ' opus ' }).model).toBe('opus');
    expect(mcpTools.create_task.input.safeParse({ ...task, model: '' }).success).toBe(false);
    expect(mcpTools.create_task.input.safeParse({ ...task, model: null }).success).toBe(false);
    expect(mcpTools.update_task.input.safeParse({ taskId: 't1', model: 'opus' }).success).toBe(true);
    expect(mcpTools.update_task.input.safeParse({ taskId: 't1', model: null }).success).toBe(true);
  });

  it('approves a named commit, not whatever is there by then', () => {
    expect(mcpTools.approve_task.input.safeParse({ taskId: 't1' }).success).toBe(false);
    expect(mcpTools.approve_task.input.safeParse({ taskId: 't1', headSha: sha }).success).toBe(true);
  });
});
