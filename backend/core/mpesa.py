import base64
from datetime import datetime
import re
import requests
from django.conf import settings


KENYAN_PHONE_RE = re.compile(r'^254[17]\d{8}$')


def format_kenyan_phone(phone: str) -> str:
    """Normalize and validate Kenyan mobile numbers into 2547XXXXXXXX / 2541XXXXXXXX."""
    cleaned = str(phone or '').strip().replace(' ', '').replace('+', '').replace('-', '')
    if cleaned.startswith('0') and len(cleaned) == 10:
        cleaned = '254' + cleaned[1:]
    elif len(cleaned) == 9 and cleaned[0] in ('7', '1'):
        cleaned = '254' + cleaned

    if not KENYAN_PHONE_RE.match(cleaned):
        raise ValueError(
            'Enter a valid Kenyan phone number (e.g. 0712345678 or 254712345678).'
        )
    return cleaned


def _mpesa_base_url() -> str:
    return (
        'https://sandbox.safaricom.co.ke'
        if getattr(settings, 'MPESA_ENV', 'sandbox') == 'sandbox'
        else 'https://api.safaricom.co.ke'
    )


def _mpesa_password(timestamp: str) -> str:
    raw_password = f"{settings.MPESA_SHORTCODE}{settings.MPESA_PASSKEY}{timestamp}"
    return base64.b64encode(raw_password.encode('utf-8')).decode('utf-8')


def get_mpesa_access_token() -> str:
    """Fetch a fresh OAuth access token from Safaricom Daraja."""
    url = f'{_mpesa_base_url()}/oauth/v1/generate?grant_type=client_credentials'
    response = requests.get(
        url,
        auth=(settings.MPESA_CONSUMER_KEY, settings.MPESA_CONSUMER_SECRET),
        timeout=15,
    )
    response.raise_for_status()
    return response.json()['access_token']


def trigger_stk_push(phone_number: str, amount: int, account_ref: str, description: str) -> dict:
    """Initiate an M-Pesa Lipa Na M-Pesa Online (STK Push) request."""
    access_token = get_mpesa_access_token()
    timestamp = datetime.now().strftime('%Y%m%d%H%M%S')
    password = _mpesa_password(timestamp)

    url = f'{_mpesa_base_url()}/mpesa/stkpush/v1/processrequest'
    formatted_phone = format_kenyan_phone(phone_number)

    callback_url = settings.MPESA_CALLBACK_URL
    callback_secret = getattr(settings, 'MPESA_CALLBACK_SECRET', '')
    if callback_secret and callback_url and 'token=' not in callback_url:
        sep = '&' if '?' in callback_url else '?'
        callback_url = f'{callback_url}{sep}token={callback_secret}'

    payload = {
        'BusinessShortCode': settings.MPESA_SHORTCODE,
        'Password': password,
        'Timestamp': timestamp,
        'TransactionType': 'CustomerPayBillOnline',
        'Amount': int(amount),
        'PartyA': formatted_phone,
        'PartyB': settings.MPESA_SHORTCODE,
        'PhoneNumber': formatted_phone,
        'CallBackURL': callback_url,
        'AccountReference': account_ref[:12],
        'TransactionDesc': description[:13],
    }

    headers = {
        'Authorization': f'Bearer {access_token}',
        'Content-Type': 'application/json',
    }
    response = requests.post(url, json=payload, headers=headers, timeout=20)
    return response.json()


def query_stk_status(checkout_request_id: str) -> dict:
    """Query Safaricom Daraja for the status of a pending STK Push transaction."""
    access_token = get_mpesa_access_token()
    timestamp = datetime.now().strftime('%Y%m%d%H%M%S')
    password = _mpesa_password(timestamp)

    url = f'{_mpesa_base_url()}/mpesa/stkpushquery/v1/query'
    payload = {
        'BusinessShortCode': settings.MPESA_SHORTCODE,
        'Password': password,
        'Timestamp': timestamp,
        'CheckoutRequestID': checkout_request_id,
    }
    headers = {
        'Authorization': f'Bearer {access_token}',
        'Content-Type': 'application/json',
    }
    response = requests.post(url, json=payload, headers=headers, timeout=20)
    return response.json()
