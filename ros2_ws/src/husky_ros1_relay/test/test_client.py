"""Tests of the rosbridge client threads against a fake rosbridge connection (no network)."""

import json
import logging
import queue
import threading
import time

from husky_ros1_relay.client import ClientParams, RosbridgeClient
from husky_ros1_relay.topics import parse_topic_table
import pytest

TABLE = parse_topic_table({
    'from_husky': [{'ros1_topic': '/status', 'ros1_type': 'husky_msgs/HuskyStatus',
                    'ros2_topic': '/status', 'ros2_type': 'husky_msgs/msg/HuskyStatus'}],
    'to_husky': [{'ros2_topic': '/husky/cmd_vel', 'ros1_topic': '/cmd_vel'}],
})
TWIST = {'linear': {'x': 0.1, 'y': 0.0, 'z': 0.0}, 'angular': {'x': 0.0, 'y': 0.0, 'z': 0.0}}
ZERO = {'linear': {'x': 0.0, 'y': 0.0, 'z': 0.0}, 'angular': {'x': 0.0, 'y': 0.0, 'z': 0.0}}


class FakeConnection:
    """Stands in for WebSocketConnection; answers pings unless 'stalled'."""

    def __init__(self, io_timeout_s):
        self.io_timeout_s = io_timeout_s
        self.sent = []
        self.inbox = queue.Queue()
        self.stalled = False
        self.closed = None  # 'abort' or 'close'
        self.send_delay_s = 0.0

    def send_text(self, text):
        if self.closed:
            raise ConnectionError('socket closed')
        if self.send_delay_s:
            time.sleep(self.send_delay_s)
        self.sent.append(json.loads(text))

    def ping(self):
        if self.closed:
            raise ConnectionError('socket closed')
        if not self.stalled:
            self.inbox.put(('control', b''))

    def recv(self):
        if self.closed:
            raise ConnectionError('socket closed')
        try:
            item = self.inbox.get(timeout=self.io_timeout_s)
        except queue.Empty:
            return None
        if isinstance(item, Exception):
            raise item
        return item

    def abort(self):
        self.closed = self.closed or 'abort'

    def close(self):
        self.closed = self.closed or 'close'

    def published(self, topic='/cmd_vel'):
        return [op['msg'] for op in self.sent if op['op'] == 'publish' and op['topic'] == topic]


class FakeServer:
    """Connection factory; can refuse connections."""

    def __init__(self):
        self.conns = []
        self.refuse = False
        self.attempts = []

    def __call__(self, url, connect_timeout_s, io_timeout_s):
        self.attempts.append(time.monotonic())
        if self.refuse:
            raise ConnectionRefusedError('refused')
        conn = FakeConnection(io_timeout_s)
        self.conns.append(conn)
        return conn


def wait_for(cond, timeout=3.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if cond():
            return True
        time.sleep(0.01)
    return False


@pytest.fixture
def setup():
    server = FakeServer()
    received = []
    params = ClientParams(url='ws://fake:9090', io_timeout_s=0.02, reconnect_initial_s=0.05,
                          reconnect_max_s=0.2, ping_interval_s=0.05, stall_timeout_s=0.3,
                          cmd_max_age_s=0.2)
    client = RosbridgeClient(params, TABLE, lambda e, m: received.append((e, m)),
                             logging.getLogger('test_relay'), connect=server)
    yield client, server, received
    client.stop()


def test_handshake_advertises_and_subscribes(setup):
    client, server, _ = setup
    client.start()
    assert wait_for(client.connected)
    ops = server.conns[0].sent
    assert ops[0] == {'op': 'advertise', 'topic': '/cmd_vel', 'type': 'geometry_msgs/Twist'}
    assert ops[1] == {'op': 'subscribe', 'topic': '/status', 'type': 'husky_msgs/HuskyStatus',
                      'throttle_rate': 0, 'queue_length': 1}


def test_command_sent_once(setup):
    client, server, _ = setup
    client.start()
    assert wait_for(client.connected)
    assert client.send_cmd(TWIST)
    conn = server.conns[0]
    assert wait_for(lambda: len(conn.published()) == 1)
    time.sleep(0.2)
    assert conn.published() == [TWIST]  # not repeated
    assert client.snapshot()['cmd_sent'] == 1


def test_command_dropped_when_not_connected(setup):
    client, server, _ = setup
    server.refuse = True
    client.start()
    assert wait_for(lambda: len(server.attempts) >= 1)
    assert not client.send_cmd(TWIST)
    assert client.snapshot()['cmd_dropped_no_link'] == 1


def test_messages_from_husky_delivered(setup):
    client, server, received = setup
    client.start()
    assert wait_for(client.connected)
    conn = server.conns[0]
    conn.inbox.put(('text', json.dumps({'op': 'publish', 'topic': '/status',
                                        'msg': {'battery_voltage': 26.0}})))
    conn.inbox.put(('text', json.dumps({'op': 'publish', 'topic': '/unknown', 'msg': {}})))
    conn.inbox.put(('text', 'garbage'))
    assert wait_for(lambda: len(received) == 1)
    entry, msg = received[0]
    assert entry.ros2_topic == '/status' and msg == {'battery_voltage': 26.0}
    assert client.snapshot()['msg_age_s']['/status'] is not None
    assert client.connected()  # bad frames do not drop the link


def test_callback_error_does_not_drop_link(setup):
    client, server, _ = setup
    client._on_message = lambda e, m: 1 / 0
    client.start()
    assert wait_for(client.connected)
    server.conns[0].inbox.put(('text', json.dumps({'op': 'publish', 'topic': '/status',
                                                   'msg': {}})))
    time.sleep(0.1)
    assert client.connected() and len(server.conns) == 1


def test_stalled_link_is_reset_and_reconnects_without_replay(setup):
    client, server, _ = setup
    client.start()
    assert wait_for(client.connected)
    first = server.conns[0]
    first.stalled = True  # no more pongs: cable pulled / Husky frozen
    time.sleep(0.32)  # past stall_timeout_s
    client.send_cmd(TWIST)  # dropped: link dead (rejected or not sent)
    assert wait_for(lambda: first.closed == 'abort')  # reset, unsent data discarded
    assert wait_for(lambda: len(server.conns) == 2 and client.connected())
    second = server.conns[1]
    time.sleep(0.1)
    assert first.published() == [] and second.published() == []  # nothing old replayed
    snap = client.snapshot()
    assert snap['connections'] == 2 and 'stalled' in snap['last_error']


def test_command_not_sent_while_link_silent(setup):
    client, server, _ = setup
    client.start()
    assert wait_for(client.connected)
    conn = server.conns[0]
    conn.stalled = True
    time.sleep(0.32)  # longer than stall_timeout_s: link counts as dead before the reset
    client.send_cmd(TWIST)
    time.sleep(0.1)
    assert conn.published() == []


def test_stale_command_dropped_when_sender_is_late(setup):
    client, server, _ = setup
    client.start()
    assert wait_for(client.connected)
    conn = server.conns[0]
    conn.send_delay_s = 0.3  # first send blocks longer than cmd_max_age_s
    client.send_cmd(TWIST)
    time.sleep(0.05)
    client.send_cmd(ZERO)  # waits behind the slow send and becomes stale
    assert wait_for(lambda: client.snapshot()['cmd_dropped_stale'] == 1, timeout=2.0)
    assert conn.published() == [TWIST]


def test_connection_error_triggers_backoff_reconnect(setup):
    client, server, _ = setup
    client.start()
    assert wait_for(client.connected)
    server.refuse = True
    server.conns[0].inbox.put(ConnectionResetError('reset by peer'))
    assert wait_for(lambda: len(server.attempts) >= 4, timeout=3.0)
    gaps = [b - a for a, b in zip(server.attempts[1:], server.attempts[2:])]
    assert gaps[-1] >= gaps[0] * 1.5  # backoff grows
    assert not client.connected()
    server.refuse = False
    assert wait_for(client.connected, timeout=3.0)


def test_state_callback_and_snapshot(setup):
    client, server, _ = setup
    states = []
    client.on_state_change = states.append
    client.start()
    assert wait_for(client.connected)
    server.conns[0].inbox.put(ConnectionResetError('x'))
    assert wait_for(lambda: states[:2] == [True, False])
    snap = client.snapshot()
    assert set(snap) >= {'connected', 'url', 'msg_age_s', 'cmd_sent', 'cmd_dropped_stale',
                         'last_error', 'connections'}
    json.dumps(snap)


def test_stop_sends_final_zero_last_and_closes():
    server = FakeServer()
    client = RosbridgeClient(ClientParams(url='ws://fake:9090', io_timeout_s=0.02),
                             TABLE, lambda e, m: None, logging.getLogger('t'), connect=server)
    client.start()
    assert wait_for(client.connected)
    client.send_cmd(TWIST)
    client.stop(final_cmd=ZERO)
    conn = server.conns[0]
    assert conn.published()[-1] == ZERO
    assert conn.closed == 'close'
    assert not client.send_cmd(TWIST)
    assert all(not t.is_alive() for t in threading.enumerate() if t.name.startswith('relay-'))


def test_bad_params_rejected():
    with pytest.raises(ValueError):
        ClientParams(url='http://x').check()
    with pytest.raises(ValueError):
        ClientParams(ping_interval_s=1.0, stall_timeout_s=0.5).check()
