"""인증 쿠키(명세 7.1 '두 서버의 토큰 쿠키 로그인').

- `access_token`: `HttpOnly; SameSite=Lax; Path=/api; Max-Age=<초>`
- `refresh_token`: `HttpOnly; SameSite=Lax; Path=/api/v1/auth; Max-Age=<묶음 남은 초>`
- Domain은 생략하고, 로컬 HTTP이므로 `Secure`는 붙이지 않는다. 토큰은 JSON 본문에 넣지 않는다.
- 지울 때는 같은 이름·Path로 `Max-Age=0`과 과거 `Expires`를 보낸다.

헤더 문자열을 직접 만든다. 토큰 값은 JWT(base64url·`.`)와 `secrets.token_urlsafe` 값이라 따옴표가
필요 없다.
"""

from starlette.responses import Response

ACCESS_COOKIE = "access_token"
ACCESS_COOKIE_PATH = "/api"
REFRESH_COOKIE = "refresh_token"
REFRESH_COOKIE_PATH = "/api/v1/auth"
_EXPIRED = "Thu, 01 Jan 1970 00:00:00 GMT"


def cookie_header(name: str, value: str, *, path: str, max_age: int) -> str:
    parts = [f"{name}={value}", "HttpOnly", f"Max-Age={max_age}", f"Path={path}", "SameSite=Lax"]
    if max_age <= 0:
        parts.insert(1, f"Expires={_EXPIRED}")
    return "; ".join(parts)


def set_auth_cookies(
    response: Response,
    *,
    access_token: str,
    access_max_age: int,
    refresh_token: str,
    refresh_max_age: int,
) -> None:
    response.headers.append(
        "set-cookie",
        cookie_header(ACCESS_COOKIE, access_token, path=ACCESS_COOKIE_PATH, max_age=access_max_age),
    )
    response.headers.append(
        "set-cookie",
        cookie_header(
            REFRESH_COOKIE, refresh_token, path=REFRESH_COOKIE_PATH, max_age=refresh_max_age
        ),
    )


def clear_auth_cookies(response: Response) -> None:
    response.headers.append(
        "set-cookie", cookie_header(ACCESS_COOKIE, "", path=ACCESS_COOKIE_PATH, max_age=0)
    )
    response.headers.append(
        "set-cookie", cookie_header(REFRESH_COOKIE, "", path=REFRESH_COOKIE_PATH, max_age=0)
    )
