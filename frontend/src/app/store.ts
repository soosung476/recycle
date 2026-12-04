import {
  combineReducers,
  configureStore,
  createListenerMiddleware,
  type ThunkAction,
  type TypedStartListening,
  type UnknownAction,
} from '@reduxjs/toolkit';
import { api } from '../api/api';
import { registerAuthListeners } from '../features/auth/authListeners';
import { authReducer } from '../features/auth/authSlice';
import { binsReducer } from '../features/bins/binsSlice';
import { dashboardReducer } from '../features/dashboard/dashboardSlice';
import { membersReducer } from '../features/members/membersSlice';
import { requestsReducer } from '../features/requests/requestsSlice';

const rootReducer = combineReducers({
  auth: authReducer,
  dashboard: dashboardReducer,
  bins: binsReducer,
  members: membersReducer,
  requests: requestsReducer,
  [api.reducerPath]: api.reducer,
});

export type RootState = ReturnType<typeof rootReducer>;

export function makeStore(preloadedState?: Partial<RootState>) {
  const listenerMiddleware = createListenerMiddleware();
  const store = configureStore({
    reducer: rootReducer,
    preloadedState,
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware().prepend(listenerMiddleware.middleware).concat(api.middleware),
  });
  registerAuthListeners(
    listenerMiddleware.startListening.withTypes<RootState, typeof store.dispatch>(),
  );
  return store;
}

export type AppStore = ReturnType<typeof makeStore>;
export type AppDispatch = AppStore['dispatch'];
export type AppThunk<ReturnType = void> = ThunkAction<
  ReturnType,
  RootState,
  unknown,
  UnknownAction
>;
export type AppStartListening = TypedStartListening<RootState, AppDispatch>;
