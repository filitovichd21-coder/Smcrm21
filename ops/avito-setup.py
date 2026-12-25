"""One-time interactive configuration for the Compose host. No restart."""
import getpass, json, os, re, sys, tempfile, warnings
from pathlib import Path
from urllib.request import Request, build_opener, HTTPRedirectHandler, ProxyHandler
from urllib.parse import urlencode
from urllib.error import HTTPError

class Direct(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None

def api(path, form=None, token=None):
    headers = {'Accept':'application/json'}
    if token:
        headers['Authorization']='Bearer '+token
    req=Request('https://api.avito.ru'+path, data=urlencode(form).encode() if form else None, headers=headers)
    with build_opener(ProxyHandler({}),Direct()).open(req,timeout=15) as response:
        return json.load(response)

def probe(client,secret):
    token=api('/token', {'grant_type':'client_credentials','client_id':client,'client_secret':secret})['access_token']
    if not token:
        raise ValueError()
    uid=str(api('/core/v1/accounts/self',token=token)['id'])
    if not re.fullmatch('[1-9][0-9]*',uid):
        raise ValueError()
    print('Профиль найден. Последние цифры ID:',uid[-4:])
    data=api('/order-management/1/orders?limit=20',token=token)
    if not isinstance(data.get('orders'),list) or not isinstance(data.get('hasMore'),bool):
        raise ValueError()
    print('Заказы доступны. На первой странице:',len(data['orders']))
    if data['hasMore']:
        second=api('/order-management/1/orders?limit=20&page=2',token=token)
        ids={str(x['id']) for x in data['orders']}
        if not second.get('orders') or any(str(x['id']) in ids for x in second['orders']):
            print('Страницы пересекаются. Нужна проверка.')
            raise ValueError()
        print('Вторая страница проверена.')
    try:
        wallet=api('/core/v1/accounts/'+uid+'/balance/',token=token)
        print('Кошелёк:', 'доступен' if isinstance(wallet.get('real'),(int,float)) else 'не подтверждён')
    except Exception:
        print('Кошелёк недоступен. Доступ к заказам подтверждён.')
    return uid

def save(path,old,values):
    lines=old.splitlines(keepends=True)
    keys='|'.join(values)
    keep=[line for line in lines if not re.match(r'^\s*(?:export\s+)?(?:'+keys+r')\s*(?:=|$)',line)]
    new=''.join(keep)
    if not new.endswith('\n'):
        new+='\n'
    for key,val in values.items():
        if not re.fullmatch('[A-Za-z0-9._~-]{1,256}',val):
            raise ValueError()
        new+=key+'='+val+'\n'
    with tempfile.NamedTemporaryFile(dir=path.parent,mode='w',delete=False) as f:
        tmp=Path(f.name)
    try:
        tmp.write_text(new)
        if path.is_symlink() or path.read_text()!=old:
            raise ValueError()
        os.replace(tmp,path)
    finally:
        tmp.unlink(missing_ok=True)

def main():
    warnings.simplefilter('error',getpass.GetPassWarning)
    path=Path('/root/sm-crm/.env')
    if os.geteuid()!=0 or not sys.stdin.isatty() or path.is_symlink() or not path.is_file():
        sys.exit('Нужна интерактивная консоль root на сервере CRM.')
    old=path.read_text()
    if not old.strip():
        raise ValueError()
    print('Используйте перевыпущенные ключи. Ввод скрыт.')
    client=getpass.getpass('Client_id: ').strip()
    secret=getpass.getpass('Client_secret: ').strip()
    if not all(re.fullmatch('[A-Za-z0-9._~-]{1,256}',v) for v in (client,secret)):
        sys.exit('Проверьте формат ключей. Настройки не изменены.')
    uid=probe(client,secret)
    if input('Сохранить настройки Авито в .env? Введите YES или Enter для отмены: ')!='YES':
        return
    save(path,old,{'AVITO_CLIENT_ID':client,'AVITO_CLIENT_SECRET':secret,'AVITO_USER_ID':uid})
    print('Настройки сохранены. Контейнер не перезапускался.')

if __name__=='__main__':
    try:
        main()
    except HTTPError as e:
        sys.exit('Ошибка Авито HTTP '+str(e.code)+'. Доступ не подтверждён. Настройки не изменены.')
    except (Exception,KeyboardInterrupt):
        sys.exit('Проверка прервана. Проверьте подключение, ключи и формат ответа.')
