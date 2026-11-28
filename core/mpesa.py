import base64
from datetime import datetime
import requests
from django.conf import settings


def format_kenyan_phone(phone: str) -> str:
    """Converts 07XXXXXXXX or +2547XXXXXXXX into 2547XXXXXXXX format."""
    cleaned = str(phone).strip().replace(' ', '').replace('+', '')
    if cleaned.startswith('0') and len(cleaned) == 10:
        return '254' + cleaned[1:]
    return cleaned


def get_mpesa_access_token() -> str:
    """Fetches a fresh OAuth access token from Safaricom Daraja."""
    base_url = (
        'https://sandbox.safaricom.co.ke'
        if settings.MPESA_ENV == 'sandbox'
        else 'https://api.safaricom.co.ke'
    )
    url = f'{base_url}/oauth/v1/generate?grant_type=client_credentials'
    response = requests.get(
        url,
        auth=(settings.MPESA_CONSUMER_KEY, settings.MPESA_CONSUMER_SECRET),
        timeout=15,
    )
    response.raise_for_status()
    return response.json()['access_token']


def trigger_stk_push(phone_number: str, amount: int, account_ref: str, description: str) -> dict:
    """Initiates an M-Pesa Lipa Na M-Pesa Online (STK Push) request."""
    access_token = get_mpesa_access_token()
    timestamp = datetime.now().strftime('%Y%m%d%H%M%S')
    raw_password = f"{settings.MPESA_SHORTCODE}{settings.MPESA_PASSKEY}{timestamp}"
    password = base64.b64encode(raw_password.encode('utf-8')).decode('utf-8')

    base_url = (
        'https://sandbox.safaricom.co.ke'
        if settings.MPESA_ENV == 'sandbox'
        else 'https://api.safaricom.co.ke'
    )
    url = f'{base_url}/mpesa/stkpush/v1/processrequest'
    formatted_phone = format_kenyan_phone(phone_number)

    payload = {
        'BusinessShortCode': settings.MPESA_SHORTCODE,
        'Password': password,
        'Timestamp': timestamp,
        'TransactionType': 'CustomerPayBillOnline',
        'Amount': int(amount),
        'PartyA': formatted_phone,
        'PartyB': settings.MPESA_SHORTCODE,
        'PhoneNumber': formatted_phone,
        'CallBackURL': settings.MPESA_CALLBACK_URL,
        'AccountReference': account_ref[:12],
        'TransactionDesc': description[:13],
    }

    headers = {
        'Authorization': f'Bearer {access_token}',
        'Content-Type': 'application/json',
    }
    response = requests.post(url, json=payload, headers=headers, timeout=20)
    return response.json()