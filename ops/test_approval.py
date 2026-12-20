import unittest, datetime, tempfile
from pathlib import Path
from unittest.mock import patch
import approval as a
import json

class Test(unittest.TestCase):
    def setUp(self):
        self.rev='a'*40
        self.now=datetime.datetime.now(datetime.timezone.utc)
        self.run_data=dict(id=10,head_sha=self.rev,head_branch='main',event='workflow_dispatch',
            run_attempt=1,path=a.WORKFLOW,status='completed',conclusion='success',
            actor=dict(login=a.OWNER),triggering_actor=dict(login=a.OWNER),
            repository=dict(full_name=a.REPO),head_repository=dict(full_name=a.REPO),
            display_title='SM-CRM deploy '+self.rev,created_at=self.now.isoformat())

    def test_gate(self):
        t=self.now.timestamp()
        self.assertTrue(a.approved(self.run_data,t))
        for key,val in dict(actor=dict(login='other'),triggering_actor=dict(login='other'),
                display_title='SM-CRM check '+self.rev,head_sha='b'*40,head_branch='dev',
                run_attempt=2,conclusion='failure',event='push',path='other',
                head_repository=dict(full_name='fork')).items():
            with self.subTest(key=key):
                self.assertFalse(a.approved(dict(self.run_data,**{key:val}),t))
        self.assertFalse(a.approved(self.run_data,t+1801))

    def test_poll_once(self):
        import os
        with tempfile.TemporaryDirectory() as d, patch.object(a,'STATE',Path(d)), patch.object(a,'ROOT',Path(d)), patch.object(a,'fetch') as fetch, patch.object(a.subprocess,'run') as run:
            (Path(d)/'approval.yml').write_bytes(b'approved')
            enabled=Path(d)/'enabled'
            enabled.touch()
            os.utime(enabled,(1,1))
            results=[json.dumps(dict(workflow_runs=[self.run_data])),json.dumps(dict(sha=self.rev)),b'approved',Path('install.sh').read_bytes()]
            fetch.side_effect=results+results
            a.poll(Path(d))
            a.poll(Path(d))
            run.assert_called_once()

if __name__=='__main__':
    unittest.main()
