export function SignOut() {
  return (
    <form action="/auth/logout" method="post">
      <button type="submit" className="underline">Sign out</button>
    </form>
  );
}
